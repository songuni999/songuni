# -*- coding: utf-8 -*-
"""
이더리움 집중 분석 (조회·분석 전용 — 주문 기능 없음)

실행: python eth_watch.py            → 수집·분석 → docs/eth.html → git 게시 → 카톡
      python eth_watch.py --dry-run  → 게시·카톡·상태저장 없이 콘솔 출력 + 로컬 html만
      python eth_watch.py --no-kakao → 게시는 하되 카톡만 생략

데이터는 전부 무료 공개 API (업비트 시세, alternative.me 공포탐욕, 바이낸스 시세·펀딩비).
업비트 계좌는 upbit_client.fetch_balances()(잔고 조회 전용)만 사용한다.
"""
import argparse
import html
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone

import pandas as pd
import requests

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATE_PATH = os.path.join(BASE_DIR, "eth_watch_state.json")
HTML_REL = "docs/eth.html"
HTML_PATH = os.path.join(BASE_DIR, "docs", "eth.html")
PAGE_URL = "https://songuni999.github.io/songuni/eth.html"

UPBIT = "https://api.upbit.com/v1"
MARKET = "KRW-ETH"
KST = timezone(timedelta(hours=9))
KAKAO_LIMIT = 200
UA = {"User-Agent": "eth-watch/1.0"}

VERDICT_UP, VERDICT_FLAT, VERDICT_DOWN = "상승 신호 우세", "중립", "하락 신호 우세"
VERDICT_SHORT = {VERDICT_UP: "상승우세", VERDICT_FLAT: "중립", VERDICT_DOWN: "하락우세"}
SCORE_TH = 2.5  # 합산 점수가 +2.5 이상이면 상승 우세, −2.5 이하면 하락 우세


# ───────────────────────── 공통 ─────────────────────────
def now_kst():
    return datetime.now(KST)


def won(x):
    return f"{x:,.0f}"


def pct(x, digits=1):
    return f"{x:+.{digits}f}%"


def man(x):
    """1,925,000 → '192.5만' (카톡용 짧은 표기)"""
    v = x / 10000
    return f"{v:,.0f}만" if abs(v) >= 1000 or abs(v - round(v)) < 0.05 else f"{v:,.1f}만"


def round_tick(p):
    """업비트 원화마켓 호가단위로 반올림 (ETH 가격대 위주)"""
    for lo, t in ((2_000_000, 1000), (1_000_000, 1000), (500_000, 500), (100_000, 100), (10_000, 10), (0, 1)):
        if p >= lo:
            return round(p / t) * t
    return p


def session_label(dt):
    return "오전" if dt.hour < 12 else ("오후" if dt.hour < 18 else "저녁")


def esc(s):
    return html.escape(str(s), quote=True)


def cls_of(x, eps=0.0):
    return "up" if x > eps else ("down" if x < -eps else "flat")


# ───────────────────────── 데이터 수집 ─────────────────────────
_session = requests.Session()
_session.headers.update(UA)


def http_json(url, params=None, retries=4):
    for attempt in range(retries):
        time.sleep(0.15)
        try:
            r = _session.get(url, params=params, timeout=10)
        except requests.RequestException:
            if attempt == retries - 1:
                raise
            time.sleep(1 + attempt)
            continue
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(0.5 * (2 ** attempt))
            continue
        r.raise_for_status()
        return r.json()
    raise RuntimeError(f"요청 실패(재시도 초과): {url}")


def candles_to_df(data, period, now):
    """업비트 캔들 → 시간순 DataFrame, 진행 중인 봉은 제외 (period = 봉 길이 timedelta)"""
    df = pd.DataFrame(data)
    if df.empty:
        return df
    df["start_utc"] = pd.to_datetime(df["candle_date_time_utc"]).dt.tz_localize("UTC")
    df = df.drop_duplicates("start_utc").sort_values("start_utc").reset_index(drop=True)
    df = df.rename(columns={"trade_price": "close", "candle_acc_trade_volume": "volume",
                            "opening_price": "open", "high_price": "high", "low_price": "low"})
    cutoff = pd.Timestamp(now.astimezone(timezone.utc) - period)
    return df[df["start_utc"] <= cutoff][["start_utc", "open", "high", "low", "close", "volume"]].reset_index(drop=True)


def fetch_upbit(now):
    ticker = http_json(f"{UPBIT}/ticker", {"markets": MARKET})[0]
    # 일봉: 200개 + 이전 200개 → 약 1년(52주) 확보
    d1 = http_json(f"{UPBIT}/candles/days", {"market": MARKET, "count": 200})
    d2 = []
    if d1:
        oldest = min(c["candle_date_time_utc"] for c in d1)
        d2 = http_json(f"{UPBIT}/candles/days", {"market": MARKET, "count": 200, "to": oldest.replace("T", " ")})
    # 4시간봉: 200개 + 이전 200개 → EMA200 계산에 충분한 길이
    h4 = http_json(f"{UPBIT}/candles/minutes/240", {"market": MARKET, "count": 200})
    if h4:
        oldest = min(c["candle_date_time_utc"] for c in h4)
        h4 = h4 + http_json(f"{UPBIT}/candles/minutes/240",
                            {"market": MARKET, "count": 200, "to": oldest.replace("T", " ")})
    h1 = http_json(f"{UPBIT}/candles/minutes/60", {"market": MARKET, "count": 200})
    return {
        "ticker": ticker,
        "day": candles_to_df(d1 + d2, timedelta(days=1), now),
        "h4": candles_to_df(h4, timedelta(hours=4), now),
        "h1": candles_to_df(h1, timedelta(hours=1), now),
    }


def fetch_extras(eth_krw):
    """보조지표. 각각 실패해도 None으로 두고 계속 진행."""
    out = {"fng": None, "funding": None, "kimp": None, "errors": {}}
    try:
        d = http_json("https://api.alternative.me/fng/", {"limit": 2})["data"]
        out["fng"] = {"value": int(d[0]["value"]), "label": d[0]["value_classification"],
                      "prev": int(d[1]["value"]) if len(d) > 1 else None}
    except Exception as e:
        out["errors"]["fng"] = f"{type(e).__name__}"
    try:
        d = http_json("https://fapi.binance.com/fapi/v1/premiumIndex", {"symbol": "ETHUSDT"})
        out["funding"] = {"rate": float(d["lastFundingRate"]) * 100, "mark": float(d["markPrice"]),
                          "next": datetime.fromtimestamp(int(d["nextFundingTime"]) / 1000, KST)}
    except Exception as e:
        out["errors"]["funding"] = f"{type(e).__name__}"
    try:
        usdt_spot = float(http_json("https://api.binance.com/api/v3/ticker/price", {"symbol": "ETHUSDT"})["price"])
        usdt_krw = float(http_json(f"{UPBIT}/ticker", {"markets": "KRW-USDT"})[0]["trade_price"])
        out["kimp"] = {"pct": (eth_krw / (usdt_spot * usdt_krw) - 1) * 100, "usd": usdt_spot, "usdt_krw": usdt_krw}
    except Exception as e:
        out["errors"]["kimp"] = f"{type(e).__name__}"
    return out


def fetch_holding():
    """업비트 보유 ETH (조회 전용). 없거나 실패하면 None."""
    try:
        import upbit_client
        for h in upbit_client.fetch_balances():
            if h.get("code") == MARKET and h.get("qty", 0) > 0:
                return {"qty": float(h["qty"]), "avg": float(h["avg_price"])}
        return None
    except Exception as e:
        print(f"  업비트 잔고 조회 실패(보유 칸 생략): {type(e).__name__}: {e}")
        return None


# ───────────────────────── 지표 ─────────────────────────
def ema(s, n):
    return s.ewm(span=n, adjust=False).mean()


def rsi(close, period=14):
    """Wilder RSI (paper_trader.rsi 와 같은 방식)"""
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / period, adjust=False, min_periods=period).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / period, adjust=False, min_periods=period).mean()
    out = 100 - 100 / (1 + gain / loss)
    return out.where(loss != 0, 100.0)


def indicators(df):
    """완성봉 DataFrame → 지표 요약 dict (+ 차트용 EMA 시리즈)"""
    c = df["close"]
    e20, e50, e200 = ema(c, 20), ema(c, 50), ema(c, 200)
    r = rsi(c, 14)
    macd = ema(c, 12) - ema(c, 26)
    sig = ema(macd, 9)
    hist = macd - sig
    mid = c.rolling(20).mean()
    sd = c.rolling(20).std(ddof=0)
    up_b, lo_b = mid + 2 * sd, mid - 2 * sd
    vol_avg = df["volume"].shift(1).rolling(20).mean()

    last = len(df) - 1
    close = float(c.iloc[-1])
    v = {
        "close": close, "bar_kst": df["start_utc"].iloc[-1].tz_convert(KST),
        "ema20": float(e20.iloc[-1]), "ema50": float(e50.iloc[-1]), "ema200": float(e200.iloc[-1]),
        "ema200_ok": len(df) >= 200,
        "rsi": float(r.iloc[-1]),
        "macd": float(macd.iloc[-1]), "signal": float(sig.iloc[-1]), "hist": float(hist.iloc[-1]),
        "hist_prev": float(hist.iloc[-2]),
        "bb_up": float(up_b.iloc[-1]), "bb_mid": float(mid.iloc[-1]), "bb_lo": float(lo_b.iloc[-1]),
        "vol_x": float(df["volume"].iloc[-1] / vol_avg.iloc[-1]) if vol_avg.iloc[-1] else 0.0,
        "bull_bar": bool(df["close"].iloc[-1] >= df["open"].iloc[-1]),
        "series": {"ema20": e20, "ema50": e50, "ema200": e200},
    }
    # 정배열/역배열
    if v["ema20"] > v["ema50"] > v["ema200"]:
        v["align"] = "정배열"
    elif v["ema20"] < v["ema50"] < v["ema200"]:
        v["align"] = "역배열"
    else:
        v["align"] = "혼조"
    # MACD 교차 (최근 3봉 안)
    diff = (macd - sig).iloc[-4:]
    v["cross"] = None
    for i in range(1, len(diff)):
        if diff.iloc[i - 1] <= 0 < diff.iloc[i]:
            v["cross"] = "골든"
        elif diff.iloc[i - 1] >= 0 > diff.iloc[i]:
            v["cross"] = "데드"
    v["hist_rising"] = v["hist"] > v["hist_prev"]
    width = v["bb_up"] - v["bb_lo"]
    v["pctb"] = (close - v["bb_lo"]) / width if width else 0.5
    _ = last
    return v


def bb_text(pb):
    if pb > 1:
        return "상단 밴드 돌파(과열 구간)"
    if pb >= 0.8:
        return "상단 밴드 근처"
    if pb > 0.55:
        return "중간선 위"
    if pb >= 0.45:
        return "중간선 부근"
    if pb >= 0.2:
        return "중간선 아래"
    if pb >= 0:
        return "하단 밴드 근처"
    return "하단 밴드 이탈(과매도 구간)"


def rsi_text(r):
    if r >= 70:
        return "과열(많이 오름)"
    if r >= 55:
        return "상승 힘 우세"
    if r > 45:
        return "중립"
    if r > 30:
        return "하락 힘 우세"
    return "과매도(많이 내림)"


def macd_text(v):
    base = "0선 위" if v["macd"] > 0 else "0선 아래"
    if v["cross"] == "골든":
        return f"골든크로스 발생({base})"
    if v["cross"] == "데드":
        return f"데드크로스 발생({base})"
    side = "상승 쪽" if v["hist"] > 0 else "하락 쪽"
    mom = "힘 커지는 중" if (v["hist"] > 0) == v["hist_rising"] else "힘 약해지는 중"
    return f"{side}, {mom}"


# ───────────────────────── 지지·저항 ─────────────────────────
def swing_points(df, k):
    """좌우 k개 봉보다 높은 고점 / 낮은 저점"""
    hi, lo = df["high"].values, df["low"].values
    out = []
    for i in range(k, len(df) - k):
        if hi[i] == max(hi[i - k:i + k + 1]):
            out.append(float(hi[i]))
        if lo[i] == min(lo[i - k:i + k + 1]):
            out.append(float(lo[i]))
    return out


def find_levels(price, day, h4, ind_d, ind_4):
    cands = []  # (가격, 이름)
    for p in swing_points(day.tail(120), 3):
        cands.append((p, "일봉 고·저점"))
    for p in swing_points(h4.tail(180), 4):
        cands.append((p, "4시간봉 고·저점"))
    for tf, v in (("일봉", ind_d), ("4시간봉", ind_4)):
        for n in (20, 50, 200):
            if n == 200 and not v["ema200_ok"]:
                continue
            cands.append((v[f"ema{n}"], f"{tf} EMA{n}"))
    cands.sort()
    # 0.8% 안에 모인 값은 한 덩어리로 (근거가 많을수록 강한 자리)
    clusters = []
    for p, name in cands:
        if clusters and p <= clusters[-1]["ref"] * 1.008:
            cl = clusters[-1]
            cl["prices"].append(p)
            cl["names"].append(name)
        else:
            clusters.append({"ref": p, "prices": [p], "names": [name]})
    levels = []
    for cl in clusters:
        lv = round_tick(sum(cl["prices"]) / len(cl["prices"]))
        names = list(dict.fromkeys(cl["names"]))
        levels.append({"price": lv, "why": " · ".join(names), "n": len(cl["prices"])})
    sup = sorted([l for l in levels if l["price"] < price * 0.998], key=lambda l: -l["price"])[:2]
    res = sorted([l for l in levels if l["price"] > price * 1.002], key=lambda l: l["price"])[:2]
    # 모자라면 (신고가·신저가 근처) 볼린저 밴드·52주 값으로 채움
    if len(res) < 2:
        for p, why in ((ind_d["bb_up"], "일봉 볼린저 상단"), (float(day.tail(365)["high"].max()), "52주 최고가"),
                       (price * 1.05, "현재가 +5%")):
            p = round_tick(p)
            if p > price * 1.002 and all(abs(p - r["price"]) / p > 0.008 for r in res):
                res.append({"price": p, "why": why, "n": 1})
            if len(res) >= 2:
                break
        res.sort(key=lambda l: l["price"])
    if len(sup) < 2:
        for p, why in ((ind_d["bb_lo"], "일봉 볼린저 하단"), (float(day.tail(365)["low"].min()), "52주 최저가"),
                       (price * 0.95, "현재가 −5%")):
            p = round_tick(p)
            if p < price * 0.998 and all(abs(p - s["price"]) / p > 0.008 for s in sup):
                sup.append({"price": p, "why": why, "n": 1})
            if len(sup) >= 2:
                break
        sup.sort(key=lambda l: -l["price"])
    for l in sup + res:
        l["dist"] = (l["price"] / price - 1) * 100
    return sup, res


# ───────────────────────── 점수·판정 ─────────────────────────
def tf_signals(tf, v):
    s = []
    c = v["close"]
    s.append((1 if c > v["ema50"] else -1,
              f"{tf} 가격이 EMA50 {'위' if c > v['ema50'] else '아래'} (중기 추세 {'위쪽' if c > v['ema50'] else '아래쪽'})"))
    if v["align"] == "정배열":
        s.append((1, f"{tf} 이동평균선 정배열 (단기>중기>장기, 상승 추세 모양)"))
    elif v["align"] == "역배열":
        s.append((-1, f"{tf} 이동평균선 역배열 (단기<중기<장기, 하락 추세 모양)"))
    if v["cross"] == "골든":
        s.append((1, f"{tf} MACD 골든크로스 (상승 쪽으로 방향 전환)"))
    elif v["cross"] == "데드":
        s.append((-1, f"{tf} MACD 데드크로스 (하락 쪽으로 방향 전환)"))
    else:
        s.append((0.5 if v["hist"] > 0 else -0.5, f"{tf} MACD {macd_text(v)}"))
    r = v["rsi"]
    if r >= 70:
        s.append((-0.5, f"{tf} RSI {r:.0f} 과열 (단기 숨고르기 가능)"))
    elif r <= 30:
        s.append((0.5, f"{tf} RSI {r:.0f} 과매도 (반등 여지)"))
    elif r >= 50:
        s.append((0.5, f"{tf} RSI {r:.0f} 50 위 (사는 힘이 조금 더 셈)"))
    else:
        s.append((-0.5, f"{tf} RSI {r:.0f} 50 아래 (파는 힘이 조금 더 셈)"))
    s.append((0.5 if v["pctb"] > 0.5 else -0.5, f"{tf} 볼린저밴드 {bb_text(v['pctb'])}"))
    if v["vol_x"] >= 1.5:
        s.append((0.5 if v["bull_bar"] else -0.5,
                  f"{tf} 거래량 평균의 {v['vol_x']:.1f}배 + {'양봉' if v['bull_bar'] else '음봉'} (힘이 실림)"))
    return s


def extra_signals(ex):
    s = []
    if ex["fng"]:
        f = ex["fng"]["value"]
        if f <= 20:
            s.append((0.5, f"공포탐욕지수 {f} 극단적 공포 (역사적으로 반등 자리였던 경우 많음)"))
        elif f >= 80:
            s.append((-0.5, f"공포탐욕지수 {f} 극단적 탐욕 (과열 주의)"))
    if ex["funding"]:
        fr = ex["funding"]["rate"]
        if fr >= 0.05:
            s.append((-0.5, f"펀딩비 {fr:.3f}% 높음 (상승 베팅 쏠림, 급락 위험)"))
        elif fr <= -0.01:
            s.append((0.5, f"펀딩비 {fr:.3f}% 마이너스 (하락 베팅 쏠림, 급반등 가능)"))
    if ex["kimp"] and ex["kimp"]["pct"] >= 5:
        s.append((-0.5, f"김치프리미엄 {ex['kimp']['pct']:.1f}% 높음 (국내 과열)"))
    return s


def judge(signals):
    score = sum(p for p, _ in signals)
    if score >= SCORE_TH:
        verdict = VERDICT_UP
        picks = sorted([x for x in signals if x[0] > 0], key=lambda x: -x[0])[:3]
    elif score <= -SCORE_TH:
        verdict = VERDICT_DOWN
        picks = sorted([x for x in signals if x[0] < 0], key=lambda x: x[0])[:3]
    else:
        verdict = VERDICT_FLAT
        pos = sorted([x for x in signals if x[0] > 0], key=lambda x: -x[0])
        neg = sorted([x for x in signals if x[0] < 0], key=lambda x: x[0])
        picks = (pos[:1] + neg[:1] + (pos[1:2] if score >= 0 else neg[1:2]))[:3]
    return score, verdict, picks


# ───────────────────────── 분석 묶음 ─────────────────────────
def analyze(now):
    up = fetch_upbit(now)
    t = up["ticker"]
    price = float(t["trade_price"])
    day, h4, h1 = up["day"], up["h4"], up["h1"]
    ind_d, ind_4 = indicators(day), indicators(h4)
    ind_1 = {"rsi": float(rsi(h1["close"]).iloc[-1])} if len(h1) > 20 else None

    # 24시간 변동: 1시간봉 기준 24시간 전 종가 대비
    ch24 = (price / float(h1["close"].iloc[-25]) - 1) * 100 if len(h1) >= 25 else float(t["signed_change_rate"]) * 100

    def ago(days):
        if len(day) > days:
            return (price / float(day["close"].iloc[-days]) - 1) * 100
        return None

    y1 = day.tail(365)  # 52주
    hi52 = float(y1["high"].max())
    lo52 = float(y1["low"].min())
    period = {
        "ch7": ago(7), "ch30": ago(30),
        "hi52": hi52, "hi52_date": y1.loc[y1["high"].idxmax(), "start_utc"].tz_convert(KST),
        "lo52": lo52, "from_hi": (price / hi52 - 1) * 100, "from_lo": (price / lo52 - 1) * 100,
        "days": len(y1),
    }
    sup, res = find_levels(price, day, h4, ind_d, ind_4)
    extras = fetch_extras(price)
    signals = tf_signals("일봉", ind_d) + tf_signals("4시간봉", ind_4) + extra_signals(extras)
    score, verdict, reasons = judge(signals)

    scen_up = (f"{won(res[0]['price'])}원 위로 4시간봉이 마감하면 상승 흐름이 이어질 가능성이 커져요"
               + (f" (다음 저항 {won(res[1]['price'])}원)." if len(res) > 1 else "."))
    scen_dn = (f"{won(sup[0]['price'])}원 아래로 깨지면"
               + (f" 다음 지지 {won(sup[1]['price'])}원까지 밀릴 수 있어요." if len(sup) > 1 else " 추가 하락할 수 있어요."))
    scen_mid = (f"그 사이({won(sup[0]['price'])}~{won(res[0]['price'])}원)에서는 방향을 정하지 못한 "
                f"박스권 움직임으로 볼 수 있어요.")

    return {
        "now": now, "price": price, "ch24": ch24,
        "vol24_krw": float(t.get("acc_trade_price_24h") or 0),
        "day": day, "h4": h4, "ind_d": ind_d, "ind_4": ind_4, "ind_1": ind_1,
        "period": period, "sup": sup, "res": res, "extras": extras,
        "signals": signals, "score": score, "verdict": verdict, "reasons": reasons,
        "scenario": [scen_up, scen_dn, scen_mid],
    }


def holding_view(a, h):
    if not h:
        return None
    price = a["price"]
    value = h["qty"] * price
    cost = h["qty"] * h["avg"]
    pnl = value - cost
    pnl_pct = (price / h["avg"] - 1) * 100 if h["avg"] else 0
    # 평균매수가가 지지·저항 사이 어디쯤인지
    lv = sorted([(l["price"], f"지지{i + 1}") for i, l in enumerate(a["sup"])]
                + [(l["price"], f"저항{i + 1}") for i, l in enumerate(a["res"])] + [(price, "현재가")])
    avg = h["avg"]
    below = [x for x in lv if x[0] <= avg]
    above = [x for x in lv if x[0] > avg]
    if not below:
        where = f"가장 낮은 {above[0][1]}({won(above[0][0])}원)보다도 아래 — 지금 가격대보다 꽤 낮게 산 편이에요."
    elif not above:
        where = (f"가장 높은 {below[-1][1]}({won(below[-1][0])}원)보다도 위 — 본전까지 가려면 "
                 f"가까운 저항들을 모두 넘어야 해요.")
    else:
        where = f"{below[-1][1]}({won(below[-1][0])}원)과 {above[0][1]}({won(above[0][0])}원) 사이예요."
    return {"qty": h["qty"], "avg": avg, "value": value, "cost": cost, "pnl": pnl, "pnl_pct": pnl_pct,
            "to_even": (avg / price - 1) * 100, "where": where}


# ───────────────────────── 상태(지난 보고) ─────────────────────────
def load_state():
    try:
        with open(STATE_PATH, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def save_state(a):
    st = {"time": a["now"].isoformat(timespec="seconds"), "session": session_label(a["now"]),
          "price": a["price"], "score": a["score"], "verdict": a["verdict"]}
    tmp = STATE_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=2)
    os.replace(tmp, STATE_PATH)


def compare_prev(a, prev):
    if not prev:
        return None
    try:
        t = datetime.fromisoformat(prev["time"])
    except (KeyError, ValueError):
        return None
    same_day = t.date() == a["now"].date()
    label = f"{'' if same_day else ('어제 ' if (a['now'].date() - t.date()).days == 1 else t.strftime('%m/%d '))}{prev.get('session', '')}"
    return {"label": label.strip(), "time": t, "price": prev["price"],
            "ch": (a["price"] / prev["price"] - 1) * 100, "score": prev.get("score"),
            "verdict": prev.get("verdict"), "changed": prev.get("verdict") != a["verdict"]}


# ───────────────────────── SVG 차트 ─────────────────────────
def svg_chart(df, ema_series, n, levels, avg_price, title_id):
    """캔들 + EMA선 + 가로선(지지·저항·평균매수가). 외부 라이브러리 없이 인라인 SVG."""
    d = df.tail(n).reset_index(drop=True)
    idx0 = len(df) - len(d)
    W, H = 420, 290
    L, R, T, B = 4, 62, 12, 22
    pw, ph = W - L - R, H - T - B
    lo = float(d["low"].min())
    hi = float(d["high"].max())
    for name, s in ema_series.items():
        seg = s.iloc[idx0:]
        lo, hi = min(lo, float(seg.min())), max(hi, float(seg.max()))
    near = [l for l in levels if l["kind"] != "avg"]
    for l in near:
        lo, hi = min(lo, l["price"]), max(hi, l["price"])
    pad = (hi - lo) * 0.04
    lo, hi = lo - pad, hi + pad

    def y(p):
        return T + (hi - p) / (hi - lo) * ph

    step = pw / len(d)
    bw = max(1.5, step * 0.62)
    parts = [f'<svg viewBox="0 0 {W} {H}" class="chart" role="img" aria-labelledby="{title_id}" preserveAspectRatio="none">']
    # 눈금
    for i in range(5):
        p = lo + (hi - lo) * i / 4
        yy = y(p)
        parts.append(f'<line x1="{L}" x2="{L + pw}" y1="{yy:.1f}" y2="{yy:.1f}" class="grid"/>'
                     f'<text x="{W - 2}" y="{yy + 3:.1f}" class="ax" text-anchor="end">{won(p)}</text>')
    # 날짜 라벨
    intraday = len(d) > 1 and (d["start_utc"].iloc[1] - d["start_utc"].iloc[0]).total_seconds() < 86400
    for i in range(len(d) // 8, len(d) - 3, max(1, len(d) // 4)):
        t = d["start_utc"].iloc[i].tz_convert(KST)
        x = L + step * (i + 0.5)
        parts.append(f'<text x="{x:.1f}" y="{H - 8}" class="ax" text-anchor="middle">{t.strftime("%m/%d")}'
                     f'{t.strftime(" %H시") if intraday else ""}</text>')
    # 캔들
    for i, r in d.iterrows():
        x = L + step * (i + 0.5)
        up = r["close"] >= r["open"]
        c = "cu" if up else "cd"
        top, bot = y(max(r["open"], r["close"])), y(min(r["open"], r["close"]))
        parts.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{y(r["high"]):.1f}" y2="{y(r["low"]):.1f}" class="{c} wick"/>'
                     f'<rect x="{x - bw / 2:.1f}" y="{top:.1f}" width="{bw:.1f}" height="{max(1.0, bot - top):.1f}" class="{c}"/>')
    # EMA
    ema_cls = {"ema20": "e20", "ema50": "e50", "ema200": "e200"}
    for name, s in ema_series.items():
        seg = s.iloc[idx0:].reset_index(drop=True)
        pts = " ".join(f"{L + step * (i + 0.5):.1f},{y(float(v)):.1f}" for i, v in enumerate(seg))
        parts.append(f'<polyline points="{pts}" class="{ema_cls[name]}" fill="none"/>')
    # 가로선 (라벨이 겹치면 위아래로 11px 간격이 되게 펼침)
    inside = sorted([l for l in levels if lo <= l["price"] <= hi], key=lambda l: -l["price"])
    tys = []
    for l in inside:
        ty = y(l["price"]) - 3
        if tys and ty < tys[-1] + 11:
            ty = tys[-1] + 11
        tys.append(ty)
    overflow = (tys[-1] - (T + ph - 2)) if tys else 0
    if overflow > 0:  # 맨 아래가 축 글자에 닿으면 묶음 전체를 위로
        tys = [t - overflow for t in tys]
        for i in range(len(tys) - 2, -1, -1):
            tys[i] = min(tys[i], tys[i + 1] - 11)
    for l, ty in zip(inside, tys):
        yy = y(l["price"])
        parts.append(f'<line x1="{L}" x2="{L + pw}" y1="{yy:.1f}" y2="{yy:.1f}" class="lv {l["kind"]}"/>'
                     f'<text x="{L + 3}" y="{ty:.1f}" class="lvt {l["kind"]}">{esc(l["label"])} {won(l["price"])}</text>')
    for l in levels:
        p = l["price"]
        if lo <= p <= hi:
            continue
        elif l["kind"] == "avg":
            yy = T + 10 if p > hi else T + ph - 4
            arrow = "▲ 위쪽" if p > hi else "▼ 아래쪽"
            parts.append(f'<text x="{L + 4}" y="{yy:.1f}" class="lvt avg">내 평균매수가 {won(p)} ({arrow}, 화면 밖)</text>')
    # 현재가
    last = float(d["close"].iloc[-1])
    parts.append(f'<rect x="{L + pw + 2}" y="{y(last) - 7:.1f}" width="{R - 6}" height="14" rx="3" class="nowbox"/>'
                 f'<text x="{L + pw + 5}" y="{y(last) + 3.5:.1f}" class="nowt">{won(last)}</text>')
    parts.append("</svg>")
    return "".join(parts)


# ───────────────────────── HTML ─────────────────────────
CSS = """
:root { --bg:#f5f6f8; --card:#fff; --text:#1a1d23; --sub:#6b7280; --border:#e5e7eb;
  --up:#d64545; --down:#2f6fed; --flat:#6b7280; --accent:#2563eb; --accent-bg:#eef2ff;
  --warn-bg:#fff7ed; --warn-border:#fed7aa; --warn-text:#9a3412; --up-bg:#fdecec; --down-bg:#e8f0fe; --flat-bg:#f1f2f4;
  --e20:#f59e0b; --e50:#8b5cf6; --e200:#10b981; --avg:#db2777; }
@media (prefers-color-scheme: dark) { :root { --bg:#111318; --card:#1b1e26; --text:#e8eaed; --sub:#9aa0a6; --border:#2b2f3a;
  --up:#ff6b6b; --down:#5b9dff; --flat:#9aa0a6; --accent:#7c9dff; --accent-bg:#1e2436;
  --warn-bg:#2a2115; --warn-border:#4d3418; --warn-text:#f4b473; --up-bg:#3a1f22; --down-bg:#1c2a44; --flat-bg:#23262e;
  --e20:#fbbf24; --e50:#a78bfa; --e200:#34d399; --avg:#f472b6; } }
* { box-sizing:border-box; }
body { margin:0; font-family:-apple-system,"Pretendard","Malgun Gothic",sans-serif; background:var(--bg); color:var(--text); line-height:1.5; }
.wrap { max-width:760px; margin:0 auto; padding:14px 14px 60px; }
h1 { font-size:19px; margin:0; } .date { color:var(--sub); font-size:12px; margin-top:2px; }
h2 { font-size:16px; margin:26px 0 10px; padding-bottom:6px; border-bottom:2px solid var(--border); }
h2 .sub, .sub { font-size:12px; color:var(--sub); font-weight:400; }
.card { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:14px 16px; margin-bottom:10px; }
.hero .price { font-size:34px; font-weight:800; font-variant-numeric:tabular-nums; letter-spacing:-0.5px; }
.hero .ch { font-size:17px; font-weight:700; margin-left:6px; }
.verdict { display:inline-block; margin-top:10px; padding:8px 16px; border-radius:999px; font-size:20px; font-weight:800; }
.verdict.up { background:var(--up-bg); color:var(--up); } .verdict.down { background:var(--down-bg); color:var(--down); }
.verdict.flat { background:var(--flat-bg); color:var(--text); }
.score { display:block; font-size:12px; color:var(--sub); margin-top:6px; }
ul.reasons { margin:10px 0 0; padding-left:0; list-style:none; font-size:14px; } ul.reasons li { margin:3px 0; }
.up { color:var(--up); } .down { color:var(--down); } .flat { color:var(--flat); }
.kv { display:grid; grid-template-columns:repeat(2,1fr); gap:8px 14px; font-variant-numeric:tabular-nums; }
.kv .k { font-size:12px; color:var(--sub); } .kv .v { font-size:17px; font-weight:700; }
.kv .big { font-size:24px; }
.note { font-size:13px; color:var(--sub); margin-top:8px; }
.chart { width:100%; height:auto; display:block; }
.chart .grid { stroke:var(--border); stroke-width:1; }
.chart .ax { fill:var(--sub); font-size:10px; }
.chart .cu { fill:var(--up); stroke:var(--up); } .chart .cd { fill:var(--down); stroke:var(--down); }
.chart .wick { stroke-width:1; }
.chart .e20 { stroke:var(--e20); stroke-width:1.8; } .chart .e50 { stroke:var(--e50); stroke-width:1.8; }
.chart .e200 { stroke:var(--e200); stroke-width:1.8; }
.chart .lv { stroke-width:1.3; stroke-dasharray:6 4; } .chart .lvt { font-size:10px; font-weight:700; paint-order:stroke; stroke:var(--card); stroke-width:3px; }
.chart .lv.sup { stroke:var(--down); } .chart .lvt.sup { fill:var(--down); }
.chart .lv.res { stroke:var(--up); } .chart .lvt.res { fill:var(--up); }
.chart .lv.avg { stroke:var(--avg); stroke-dasharray:2 3; stroke-width:2; } .chart .lvt.avg { fill:var(--avg); }
.chart .nowbox { fill:var(--text); } .chart .nowt { fill:var(--bg); font-size:10px; font-weight:700; }
.legend { font-size:12px; color:var(--sub); display:flex; flex-wrap:wrap; gap:4px 12px; margin-bottom:6px; }
.legend i { display:inline-block; width:14px; height:3px; vertical-align:middle; margin-right:4px; border-radius:2px; }
.tw { overflow-x:auto; -webkit-overflow-scrolling:touch; background:var(--card); border:1px solid var(--border); border-radius:14px; }
table { border-collapse:collapse; width:100%; font-size:13px; font-variant-numeric:tabular-nums; }
th, td { padding:8px 10px; border-bottom:1px solid var(--border); text-align:left; vertical-align:top; }
th { font-size:12px; color:var(--sub); font-weight:600; background:var(--bg); white-space:nowrap; }
table.fix { table-layout:fixed; } table.fix td, table.fix th { white-space:normal; word-break:keep-all; overflow-wrap:anywhere; }
td.n { text-align:right; white-space:nowrap; } tr:last-child td { border-bottom:none; }
.term { font-size:11.5px; color:var(--sub); display:block; margin-top:2px; }
.scen p { margin:6px 0; font-size:14px; } .scen b.up { color:var(--up); } .scen b.down { color:var(--down); }
.miss { color:var(--sub); }
.disclaimer { background:var(--warn-bg); border:1px solid var(--warn-border); color:var(--warn-text);
  padding:12px 14px; border-radius:12px; font-size:13px; margin-top:26px; }
footer { color:var(--sub); font-size:12px; text-align:center; margin-top:14px; }
"""


def build_html(a, hv, cmp, run_id):
    p = a["price"]
    vd = a["verdict"]
    vcls = {VERDICT_UP: "up", VERDICT_DOWN: "down"}.get(vd, "flat")
    ind_d, ind_4, per, ex = a["ind_d"], a["ind_4"], a["period"], a["extras"]
    gen = a["now"].strftime("%Y-%m-%d %H:%M")

    # ── 상단
    reasons = "".join(f"<li>{'🔺' if s > 0 else '🔻'} {esc(t)}</li>" for s, t in a["reasons"])
    hero = (f'<div class="card hero"><div class="sub">이더리움(ETH) 현재가 · 업비트</div>'
            f'<div><span class="price">{won(p)}원</span><span class="ch {cls_of(a["ch24"])}">{pct(a["ch24"], 2)}</span>'
            f'<span class="sub"> 24시간</span></div>'
            f'<div class="verdict {vcls}">{esc(vd)}</div><span class="score">신호 합계 {a["score"]:+.1f}점 '
            f'(+{SCORE_TH} 이상 상승 우세 · −{SCORE_TH} 이하 하락 우세)</span>'
            f'<ul class="reasons">{reasons}</ul></div>')

    if hv:
        hold = (f'<div class="card"><div class="sub" style="margin-bottom:8px">💼 내 이더리움 (업비트 잔고, 조회 전용)</div>'
                f'<div class="kv">'
                f'<div><div class="k">평가 손익</div><div class="v big {cls_of(hv["pnl"])}">{pct(hv["pnl_pct"], 2)}</div></div>'
                f'<div><div class="k">손익 금액</div><div class="v {cls_of(hv["pnl"])}">{hv["pnl"]:+,.0f}원</div></div>'
                f'<div><div class="k">보유 수량</div><div class="v">{hv["qty"]:.6g} ETH</div></div>'
                f'<div><div class="k">평가금액</div><div class="v">{won(hv["value"])}원</div></div>'
                f'<div><div class="k">평균매수가</div><div class="v">{won(hv["avg"])}원</div></div>'
                f'<div><div class="k">본전까지</div><div class="v">{pct(hv["to_even"], 1) if hv["to_even"] > 0 else "이미 수익 구간"}</div></div>'
                f'</div><div class="note">평균매수가 위치: {esc(hv["where"])}</div></div>')
    else:
        hold = '<div class="card"><span class="miss">💼 보유 정보를 불러오지 못했어요 (또는 보유 ETH 없음).</span></div>'

    # ── 차트
    def levels_for():
        lv = [{"price": l["price"], "label": f"지지{i + 1}", "kind": "sup"} for i, l in enumerate(a["sup"])]
        lv += [{"price": l["price"], "label": f"저항{i + 1}", "kind": "res"} for i, l in enumerate(a["res"])]
        if hv:
            lv.append({"price": hv["avg"], "label": "내 평균매수가", "kind": "avg"})
        return lv

    s4 = {k: ind_4["series"][k] for k in ("ema20", "ema50")}
    chart4 = svg_chart(a["h4"], s4, 60, levels_for(), hv["avg"] if hv else None, "c4")
    sd = {k: ind_d["series"][k] for k in ("ema20", "ema50", "ema200")}
    chartd = svg_chart(a["day"], sd, 90, levels_for(), hv["avg"] if hv else None, "cd")
    legend4 = ('<div class="legend"><span><i style="background:var(--e20)"></i>EMA20</span>'
               '<span><i style="background:var(--e50)"></i>EMA50</span>'
               '<span><i style="background:var(--up)"></i>저항선</span><span><i style="background:var(--down)"></i>지지선</span>'
               + ('<span><i style="background:var(--avg)"></i>내 평균매수가</span>' if hv else "") + '</div>')
    legendd = legend4.replace('EMA50</span>', 'EMA50</span><span><i style="background:var(--e200)"></i>EMA200</span>', 1)

    # ── 지표 표
    def ema_cell(v):
        c = v["close"]
        marks = " ".join(f"EMA{n} {'위' if c > v[f'ema{n}'] else '아래'}" for n in (20, 50, 200)
                         if n != 200 or v["ema200_ok"])
        return f'{esc(v["align"])}<span class="term">가격이 {marks}</span>'

    rows = [
        ("추세 (이동평균선)", ema_cell(ind_d), ema_cell(ind_4),
         "EMA = 최근 가격의 평균선. 가격이 선 위면 상승 쪽, 20>50>200 순서(정배열)면 상승 추세 모양."),
        ("RSI(14)", f'{ind_d["rsi"]:.1f}<span class="term">{rsi_text(ind_d["rsi"])}</span>',
         f'{ind_4["rsi"]:.1f}<span class="term">{rsi_text(ind_4["rsi"])}</span>',
         "0~100. 70 넘으면 많이 올라 과열, 30 아래면 많이 내려 과매도."),
        ("MACD(12,26,9)", esc(macd_text(ind_d)), esc(macd_text(ind_4)),
         "추세의 방향과 힘. 골든크로스=상승 전환 신호, 데드크로스=하락 전환 신호."),
        ("볼린저밴드(20,2)", f'{esc(bb_text(ind_d["pctb"]))}<span class="term">하단 {won(ind_d["bb_lo"])} · 상단 {won(ind_d["bb_up"])}</span>',
         f'{esc(bb_text(ind_4["pctb"]))}<span class="term">하단 {won(ind_4["bb_lo"])} · 상단 {won(ind_4["bb_up"])}</span>',
         "평소 가격이 움직이는 범위. 상단 밖=과열, 하단 밖=과매도 구간."),
        ("거래량", f'평균의 {ind_d["vol_x"]:.1f}배', f'평균의 {ind_4["vol_x"]:.1f}배',
         "직전 20개 봉 평균 대비. 1.5배 넘으면 힘이 실린 움직임."),
    ]
    trs = "".join(f'<tr><td><b>{k}</b><span class="term">{esc(t)}</span></td><td>{d}</td><td>{h}</td></tr>'
                  for k, d, h, t in rows)
    ind_tbl = (f'<div class="tw"><table class="fix"><colgroup><col style="width:36%"><col><col></colgroup>'
               f'<thead><tr><th>지표</th><th>일봉<span class="term">{ind_d["bar_kst"].strftime("%m/%d")} 봉까지</span></th>'
               f'<th>4시간봉<span class="term">{ind_4["bar_kst"].strftime("%m/%d %H시")} 봉까지</span></th></tr></thead><tbody>{trs}</tbody></table></div>')
    if a["ind_1"]:
        ind_tbl += f'<div class="note">참고: 1시간봉 RSI {a["ind_1"]["rsi"]:.1f} ({rsi_text(a["ind_1"]["rsi"])}) — 아주 짧은 흐름.</div>'

    # ── 지지·저항 표
    lrows = []
    for i, l in reversed(list(enumerate(a["res"]))):
        lrows.append(f'<tr><td class="up"><b>저항{i + 1}</b></td><td class="n">{won(l["price"])}원</td>'
                     f'<td class="n up">{pct(l["dist"])}</td><td>{esc(l["why"])}</td></tr>')
    lrows.append(f'<tr><td><b>현재가</b></td><td class="n"><b>{won(p)}원</b></td><td class="n">—</td><td></td></tr>')
    for i, l in enumerate(a["sup"]):
        lrows.append(f'<tr><td class="down"><b>지지{i + 1}</b></td><td class="n">{won(l["price"])}원</td>'
                     f'<td class="n down">{pct(l["dist"])}</td><td>{esc(l["why"])}</td></tr>')
    lv_tbl = (f'<div class="tw"><table><thead><tr><th>구분</th><th>가격</th><th>현재가 대비</th><th>근거</th></tr></thead>'
              f'<tbody>{"".join(lrows)}</tbody></table></div>'
              f'<div class="note">지지선 = 떨어질 때 멈추기 쉬운 가격대, 저항선 = 오를 때 막히기 쉬운 가격대. '
              f'최근 고점·저점과 이동평균선이 모인 곳을 골랐어요.</div>')

    # ── 기간 변동
    def pc(x):
        return f'<span class="{cls_of(x)}">{pct(x)}</span>' if x is not None else '<span class="miss">—</span>'

    period_html = (f'<div class="card"><div class="kv">'
                   f'<div><div class="k">7일 변동</div><div class="v">{pc(per["ch7"])}</div></div>'
                   f'<div><div class="k">30일 변동</div><div class="v">{pc(per["ch30"])}</div></div>'
                   f'<div><div class="k">52주 최고가 대비</div><div class="v">{pc(per["from_hi"])}</div></div>'
                   f'<div><div class="k">52주 최저가 대비</div><div class="v">{pc(per["from_lo"])}</div></div>'
                   f'</div><div class="note">52주 최고가 {won(per["hi52"])}원({per["hi52_date"].strftime("%Y-%m-%d")}) · '
                   f'최저가 {won(per["lo52"])}원 (최근 {per["days"]}일 일봉 기준)</div></div>')

    # ── 보조지표
    miss = '<span class="miss">불러오지 못함</span>'
    if ex["fng"]:
        f = ex["fng"]
        fk = {"Extreme Fear": "극단적 공포", "Fear": "공포", "Neutral": "중립", "Greed": "탐욕",
              "Extreme Greed": "극단적 탐욕"}.get(f["label"], f["label"])
        fng = f'<b>{f["value"]}</b> ({esc(fk)})' + (f' · 어제 {f["prev"]}' if f["prev"] is not None else "")
    else:
        fng = miss
    if ex["funding"]:
        fr = ex["funding"]["rate"]
        ftxt = ("상승 베팅 쏠림(과열)" if fr >= 0.05 else "상승 베팅 약간 많음(보통)" if fr > 0
                else "하락 베팅 쏠림" if fr <= -0.01 else "균형에 가까움")
        fund = f'<b>{fr:+.4f}%</b> ({ftxt})'
    else:
        fund = miss
    if ex["kimp"]:
        k = ex["kimp"]
        ktxt = "국내 과열" if k["pct"] >= 5 else ("국내가 더 쌈(역프리미엄)" if k["pct"] < 0 else "보통 수준")
        kimp = (f'<b>{k["pct"]:+.2f}%</b> ({ktxt})<span class="term">바이낸스 ${k["usd"]:,.2f} × 업비트 USDT '
                f'{won(k["usdt_krw"])}원 기준</span>')
    else:
        kimp = miss
    aux = (f'<div class="tw"><table><tbody>'
           f'<tr><td><b>공포탐욕지수</b><span class="term">코인 시장 분위기 0(극단적 공포)~100(극단적 탐욕)</span></td><td>{fng}</td></tr>'
           f'<tr><td><b>펀딩비</b><span class="term">바이낸스 선물(8시간마다). +면 오른다에 건 사람이 더 많음</span></td><td>{fund}</td></tr>'
           f'<tr><td><b>김치프리미엄</b><span class="term">업비트 가격이 해외보다 몇 % 비싼지</span></td><td>{kimp}</td></tr>'
           f'</tbody></table></div>')

    # ── 지난 보고 대비
    if cmp:
        vchg = (f'{esc(VERDICT_SHORT.get(cmp["verdict"], cmp["verdict"] or "?"))} → <b>{esc(VERDICT_SHORT[vd])}</b>'
                if cmp["changed"] else f'{esc(VERDICT_SHORT[vd])} 유지')
        cmp_html = (f'<div class="card"><div class="kv">'
                    f'<div><div class="k">지난 보고 ({esc(cmp["label"])} {cmp["time"].strftime("%m/%d %H:%M")})</div>'
                    f'<div class="v">{won(cmp["price"])}원</div></div>'
                    f'<div><div class="k">그 뒤 가격 변화</div><div class="v {cls_of(cmp["ch"])}">{pct(cmp["ch"], 2)}</div></div>'
                    f'<div><div class="k">판정 변화</div><div class="v">{vchg}</div></div>'
                    f'<div><div class="k">점수 변화</div><div class="v">{(cmp["score"] or 0):+.1f} → {a["score"]:+.1f}</div></div>'
                    f'</div></div>')
    else:
        cmp_html = '<div class="card"><span class="miss">첫 보고라 비교할 지난 기록이 없어요.</span></div>'

    scen = a["scenario"]
    scen_html = (f'<div class="card scen"><p><b class="up">▲ 위로</b> {esc(scen[0])}</p>'
                 f'<p><b class="down">▼ 아래로</b> {esc(scen[1])}</p><p>↔ {esc(scen[2])}</p>'
                 f'<div class="note">"4시간봉 마감"은 4시간짜리 봉이 끝났을 때의 가격(업비트 기준 01·05·09·13·17·21시)을 말해요. '
                 f'잠깐 찍고 내려오는 경우가 많아서 마감 가격으로 확인하는 게 더 믿을 만해요.</div></div>')

    return f"""<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="eth-run" content="{run_id}">
<title>이더리움 집중 분석</title>
<style>{CSS}</style>
</head>
<body>
<div class="wrap">
<header><h1>🔷 이더리움 집중 분석</h1><div class="date">생성 {gen} KST · 하루 2번(08:30·20:30) 자동 갱신</div></header>
<h2>📌 지금 상태</h2>
{hero}
{hold}
<h2>📈 4시간봉 차트 <span class="sub">최근 60개(약 10일) · 빨강 양봉 / 파랑 음봉</span></h2>
<div class="card">{legend4}{chart4}</div>
<h2>📅 일봉 차트 <span class="sub">최근 90일</span></h2>
<div class="card">{legendd}{chartd}</div>
<h2>🧭 지지선 · 저항선</h2>
{lv_tbl}
<h2>🔮 시나리오 <span class="sub">이렇게 되면 이럴 수 있다 (예측 아님)</span></h2>
{scen_html}
<h2>📊 지표 한눈에 보기</h2>
{ind_tbl}
<h2>🗓 기간별 변동</h2>
{period_html}
<h2>🌡 시장 분위기 (보조지표)</h2>
{aux}
<h2>🔁 지난 보고 대비</h2>
{cmp_html}
<div class="disclaimer">⚠ 이 페이지는 공개 시세로 계산한 <b>참고용 분석</b>이에요. 신호와 가격대만 보여 줄 뿐 매수·매도를 권하지 않으며,
<b>투자 판단과 책임은 본인 몫</b>이에요. 코인은 하루에도 10% 넘게 움직일 수 있어요.</div>
<footer>데이터: 업비트 · alternative.me · 바이낸스 (무료 공개 API) · 생성 {gen} KST</footer>
</div>
</body>
</html>
"""


# ───────────────────────── 카톡 ─────────────────────────
def kakao_text(a, hv, cmp):
    vs = VERDICT_SHORT[a["verdict"]]
    icon = {VERDICT_UP: "📈", VERDICT_DOWN: "📉"}.get(a["verdict"], "➖")
    vline = f"판정: {vs}"
    if cmp:
        vline += (f"({cmp['label']} {VERDICT_SHORT.get(cmp['verdict'], '?')}→{vs})" if cmp["changed"]
                  else f"({cmp['label']}과 같음)")
    lines = [f"{icon} 이더리움 {session_label(a['now'])} 보고",
             f"현재 {won(a['price'])}원({pct(a['ch24'])})",
             vline,
             f"지지 {man(a['sup'][0]['price'])} / 저항 {man(a['res'][0]['price'])}" if a["sup"] and a["res"] else None,
             f"내 손익 {pct(hv['pnl_pct'])}" if hv else None,
             f"지난 보고 대비 {pct(cmp['ch'])}" if cmp else None,
             "자세히 보기 ↓"]
    lines = [l for l in lines if l]
    msg = "\n".join(lines)
    # 길면 덜 중요한 줄부터 뺀다
    for drop in ("지난 보고 대비",):
        if len(msg) <= KAKAO_LIMIT:
            break
        lines = [l for l in lines if not l.startswith(drop)]
        msg = "\n".join(lines)
    return msg[:KAKAO_LIMIT]


# ───────────────────────── 게시 ─────────────────────────
def _git(*args, timeout=120):
    return subprocess.run(["git", *args], cwd=BASE_DIR, capture_output=True,
                          text=True, encoding="utf-8", errors="replace", timeout=timeout)


def _wait_index_lock(max_wait=60):
    lock = os.path.join(BASE_DIR, ".git", "index.lock")
    waited = 0
    while os.path.exists(lock) and waited < max_wait:
        time.sleep(3)
        waited += 3
    return not os.path.exists(lock)


def _git_retry(*args, tries=4):
    r = None
    for i in range(tries):
        _wait_index_lock()
        r = _git(*args)
        out = (r.stdout or "") + (r.stderr or "")
        if r.returncode == 0 or "index.lock" not in out:
            return r
        time.sleep(5 * (i + 1))
    return r


def publish(now):
    """docs/eth.html 만 커밋·푸시. 실패하면 False."""
    try:
        add = _git_retry("add", HTML_REL)
        if add.returncode != 0:
            print("  git add 실패:", add.stderr.strip())
            return False
        msg = f"이더리움 분석 갱신 {now.strftime('%Y-%m-%d %H:%M')}\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
        commit = _git_retry("commit", "-m", msg, "--", HTML_REL)
        out = (commit.stdout or "") + (commit.stderr or "")
        if commit.returncode != 0 and "nothing to commit" not in out and "no changes added" not in out:
            print("  git commit 실패:", out.strip())
            return False
        for attempt in range(3):
            push = _git("push", "origin", "main")
            if push.returncode == 0:
                return True
            print(f"  git push 실패({attempt + 1}회): {push.stderr.strip()[:200]}")
            _wait_index_lock()
            pull = _git("pull", "--rebase", "--autostash", "origin", "main")
            if pull.returncode != 0:
                print("  git pull --rebase 실패:", (pull.stderr or pull.stdout).strip()[:300])
                _git("rebase", "--abort")
            time.sleep(5)
        return False
    except Exception as e:
        print(f"  게시 실패: {type(e).__name__}: {e}")
        return False


def wait_for_pages(run_id, timeout=240):
    marker = f'content="{run_id}"'
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            r = requests.get(PAGE_URL, params={"_": int(time.time())}, timeout=10, headers={"Cache-Control": "no-cache"})
            if marker in r.text:
                print("[게시] 페이지 반영 확인")
                return True
        except requests.RequestException:
            pass
        time.sleep(10)
    print(f"[게시] {timeout}초 안에 반영 확인 못 함 → 카톡은 그대로 전송")
    return False


# ───────────────────────── 콘솔 출력 ─────────────────────────
def print_summary(a, hv, cmp):
    d, h = a["ind_d"], a["ind_4"]
    per, ex = a["period"], a["extras"]
    print(f"현재가 {won(a['price'])}원 | 24시간 {pct(a['ch24'], 2)} | 7일 {pct(per['ch7'])} | 30일 {pct(per['ch30'])} | "
          f"52주 고점({won(per['hi52'])}) 대비 {pct(per['from_hi'])}")
    print(f"판정: {a['verdict']} (점수 {a['score']:+.1f})")
    for s, t in a["reasons"]:
        print(f"  {'+' if s > 0 else '-'} {t}")
    for tf, v in (("일봉", d), ("4시간봉", h)):
        print(f"[{tf} {v['bar_kst'].strftime('%m/%d %H:%M')}] 종가 {won(v['close'])} | EMA20 {won(v['ema20'])} "
              f"EMA50 {won(v['ema50'])} EMA200 {won(v['ema200'])}{'' if v['ema200_ok'] else '(데이터 부족)'} {v['align']} | "
              f"RSI {v['rsi']:.1f} | MACD {v['macd']:,.0f}/{v['signal']:,.0f} hist {v['hist']:,.0f} ({macd_text(v)}) | "
              f"BB {bb_text(v['pctb'])} %B {v['pctb']:.2f} | 거래량 {v['vol_x']:.2f}배")
    print("저항: " + " / ".join(f"{won(l['price'])}({pct(l['dist'])}, {l['why']})" for l in a["res"]))
    print("지지: " + " / ".join(f"{won(l['price'])}({pct(l['dist'])}, {l['why']})" for l in a["sup"]))
    for s in a["scenario"]:
        print(f"  · {s}")
    print("보조: 공포탐욕 " + (f"{ex['fng']['value']}({ex['fng']['label']}, 어제 {ex['fng']['prev']})" if ex["fng"] else "불러오지 못함")
          + " | 펀딩비 " + (f"{ex['funding']['rate']:+.4f}%" if ex["funding"] else "불러오지 못함")
          + " | 김프 " + (f"{ex['kimp']['pct']:+.2f}%" if ex["kimp"] else "불러오지 못함")
          + (f" (오류: {ex['errors']})" if ex["errors"] else ""))
    if hv:
        print(f"보유: {hv['qty']:.6g} ETH | 평균 {won(hv['avg'])} | 평가 {won(hv['value'])} | "
              f"손익 {hv['pnl']:+,.0f}원({pct(hv['pnl_pct'], 2)}) | {hv['where']}")
    else:
        print("보유: 불러오지 못함/없음")
    if cmp:
        print(f"지난 보고({cmp['label']} {cmp['time'].strftime('%m/%d %H:%M')}) {won(cmp['price'])} → {pct(cmp['ch'], 2)}, "
              f"판정 {cmp['verdict']} → {a['verdict']}")
    else:
        print("지난 보고: 없음(첫 실행)")


def main():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    ap = argparse.ArgumentParser(description="이더리움 집중 분석 (주문 기능 없음)")
    ap.add_argument("--dry-run", action="store_true", help="게시·카톡·상태저장 없이 콘솔 출력 + 로컬 html만")
    ap.add_argument("--no-kakao", action="store_true", help="카톡 전송만 생략")
    args = ap.parse_args()

    now = now_kst()
    run_id = now.strftime("%Y%m%d%H%M%S")
    print(f"\n===== 이더리움 분석 {now.strftime('%Y-%m-%d %H:%M:%S')} KST{' (dry-run)' if args.dry_run else ''} =====")
    try:
        a = analyze(now)
    except Exception as e:
        print(f"분석 실패: {type(e).__name__}: {e}")
        return 1
    hv = holding_view(a, fetch_holding())
    cmp = compare_prev(a, load_state())
    print_summary(a, hv, cmp)

    os.makedirs(os.path.dirname(HTML_PATH), exist_ok=True)
    with open(HTML_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write(build_html(a, hv, cmp, run_id))
    print(f"[html] {HTML_PATH} 생성")

    msg = kakao_text(a, hv, cmp)
    print(f"[카톡 미리보기 {len(msg)}자]\n{msg}")

    if args.dry_run:
        print("[게시·카톡] dry-run이라 생략 (상태파일도 저장 안 함)")
        return 0

    save_state(a)
    published = publish(now)
    if published:
        print(f"[게시] 푸시 완료 → {PAGE_URL}")
        if not args.no_kakao:
            wait_for_pages(run_id)
    else:
        print("[게시] 실패 — 카톡 링크는 이전 페이지를 보여 줄 수 있어요")

    if args.no_kakao:
        print("[카톡] --no-kakao 생략")
        return 0
    try:
        import kakao_sender
        kakao_sender.send_text(msg, link=PAGE_URL)
        print("[카톡] 전송 완료")
    except Exception as e:
        print(f"[카톡] 전송 실패: {type(e).__name__}: {e}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
