#!/usr/bin/env python3
"""Fetch upcoming San Francisco & Bay Area events from 19hz.info and SF Funcheap into events.json."""

from __future__ import annotations

import hashlib
import html
import json
import os
import re
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path
from zoneinfo import ZoneInfo

PT = ZoneInfo("America/Los_Angeles")
NINETEEN_HZ_URL = "https://19hz.info/eventlisting_BayArea.php"
FUNCHEAP_URL = "https://sf.funcheap.com/feed/"
MAX_EVENTS = 120
MAX_RESPONSE_BYTES = 5 * 1024 * 1024
HTTP_RETRIES = 2

SCRIPT_STYLE_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1\s*>", re.IGNORECASE | re.DOTALL)
TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")
ILLEGAL_XML_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")
BOILERPLATE_RE = re.compile(
    r"\s*The post\s+.+?\s+appeared first on\s+.*$",
    re.IGNORECASE,
)
DATE_MD_RE = re.compile(
    r"\b(January|Jan|February|Feb|March|Mar|April|Apr|May|June|Jun|July|Jul|August|Aug|September|Sept|Sep|October|Oct|November|Nov|December|Dec)\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\b",
    re.IGNORECASE,
)
TIME_RE = re.compile(
    r"\b(\d{1,2}(?::\d{2})?\s*(?:am|pm)(?:\s*[-–]\s*\d{1,2}(?::\d{2})?\s*(?:am|pm))?)\b",
    re.IGNORECASE,
)
PRICE_RE = re.compile(
    r"(?:\bfree\b|\$\d+(?:\.\d{2})?(?:\s*[-–—]\s*\$?\d+(?:\.\d{2})?)?\b)",
    re.IGNORECASE,
)
TITLE_SLASH_DATE_RE = re.compile(r"^\s*(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?\s*[:\-–]\s*")
DATE_SLASH_RE = re.compile(r"\b(\d{1,2})/(\d{1,2})/(\d{2,4})\b")
TRAILING_PRICE_RE = re.compile(
    r"\s*[-–—]\s*(FREE|\$\d+(?:\.\d{2})?(?:\s*[-–—]\s*\$?\d+(?:\.\d{2})?)?(?:\+)?)\s*$",
    re.IGNORECASE,
)
TRAILING_VENUE_RE = re.compile(r"\s*\(([^()]{2,60})\)\s*$")
GENERIC_SF_VENUE = {"sf", "san francisco", "bay area", "oakland", "berkeley"}
NON_VENUE_PAREN_RE = re.compile(
    r"^(?:\d{2}\+|all\s+ages|sold\s+out|cancel(?:ed|led)|postponed|rescheduled|free|online|virtual|livestream|day\s*\d+|part\s*\d+|\$\d.*)$",
    re.IGNORECASE,
)
PLACEHOLDER_TAG_RE = re.compile(r"^(?:-+\s*select\b.*|none|n/a|uncategorized)$", re.IGNORECASE)
VENUE_CITY_RE = re.compile(r"^(.*?)\s*\(([^()]+)\)\s*$")

MONTH_MAP = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}


def sanitize_url(raw: str | None, base_url: str = "") -> str:
    if not raw:
        return ""
    candidate = raw.strip()
    if not candidate:
        return ""
    try:
        joined = urllib.parse.urljoin(base_url, candidate) if base_url else candidate
        parts = urllib.parse.urlsplit(joined)
        if parts.scheme.lower() not in ("http", "https") or not parts.netloc:
            return ""
        return urllib.parse.urlunsplit(
            (parts.scheme.lower(), parts.netloc, parts.path, parts.query, parts.fragment)
        )
    except Exception:
        return ""


def clean_text(raw: str | None, max_len: int = 200) -> str:
    if not raw:
        return ""
    text = html.unescape(raw)
    text = SCRIPT_STYLE_RE.sub(" ", text)
    text = TAG_RE.sub(" ", text)
    text = html.unescape(text)
    text = WS_RE.sub(" ", text).strip()
    text = BOILERPLATE_RE.sub("", text).strip()
    if len(text) > max_len:
        cut = text[: max_len - 1]
        text = (cut.rsplit(" ", 1)[0] if " " in cut else cut) + "…"
    return text


def clean_url(raw: str | None, base_url: str = "") -> str:
    url = sanitize_url(raw, base_url=base_url)
    if not url:
        return ""
    try:
        parts = urllib.parse.urlsplit(url)
        pairs = urllib.parse.parse_qsl(parts.query, keep_blank_values=False)
        kept = [(k, v) for k, v in pairs if not k.lower().startswith("utm_")]
        return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, urllib.parse.urlencode(kept), ""))
    except Exception:
        return ""


def http_get_bytes(url: str, headers: dict[str, str], timeout: int = 15) -> bytes:
    last_exc: Exception | None = None
    for attempt in range(HTTP_RETRIES + 1):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read(MAX_RESPONSE_BYTES + 1)
                if len(data) > MAX_RESPONSE_BYTES:
                    raise ValueError(f"Response exceeded {MAX_RESPONSE_BYTES} bytes limit")
                return data
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code in (429,) or 500 <= exc.code < 600:
                if attempt < HTTP_RETRIES:
                    time.sleep(1.0 * (2 ** attempt))
                    continue
            raise
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_exc = exc
            if attempt < HTTP_RETRIES:
                time.sleep(1.0 * (2 ** attempt))
                continue
            raise
    if last_exc is not None:
        raise last_exc
    raise RuntimeError(f"Failed to fetch {url}")


def parse_xml_bytes(xml_bytes: bytes) -> ET.Element:
    if xml_bytes.startswith(b"\xef\xbb\xbf"):
        xml_bytes = xml_bytes[3:]
    text = xml_bytes.decode("utf-8", errors="replace").lstrip("\ufeff")
    text = ILLEGAL_XML_RE.sub("", text).lstrip()
    return ET.fromstring(text.encode("utf-8"))


def make_id(source: str, title: str, event_date: str, venue: str) -> str:
    digest = hashlib.sha1(f"{source}|{title.lower()}|{event_date}|{venue.lower()}".encode("utf-8")).hexdigest()
    return f"{source.lower().replace(' ', '-')}-{digest[:10]}"


def resolve_month_day(month_str: str, day_num: int, year_str: str | None, today: date) -> str | None:
    month = MONTH_MAP.get(month_str[:3].lower())
    if not month:
        return None
    max_future = today + timedelta(days=365)

    if year_str:
        try:
            candidate = date(int(year_str), month, day_num)
        except ValueError:
            return None
    else:
        candidate: date | None = None
        try:
            candidate = date(today.year, month, day_num)
        except ValueError:
            # Handle Feb 29 when today.year is non-leap and next year is leap
            try:
                candidate = date(today.year + 1, month, day_num)
            except ValueError:
                return None
        if candidate < today - timedelta(days=30):
            try:
                candidate = date(today.year + 1, month, day_num)
            except ValueError:
                return None

    if candidate > max_future:
        return None
    return candidate.isoformat()


def resolve_numeric_date(month: int, day_num: int, year_str: str | None, today: date) -> str | None:
    if not (1 <= month <= 12 and 1 <= day_num <= 31):
        return None
    max_future = today + timedelta(days=365)
    min_past = today - timedelta(days=30)

    if year_str:
        yr = int(year_str)
        if len(year_str) == 2:
            yr += 2000
        try:
            candidate = date(yr, month, day_num)
        except ValueError:
            return None
    else:
        try:
            candidate = date(today.year, month, day_num)
        except ValueError:
            try:
                candidate = date(today.year + 1, month, day_num)
            except ValueError:
                return None
        if candidate < min_past:
            try:
                candidate = date(today.year + 1, month, day_num)
            except ValueError:
                return None

    if candidate > max_future or candidate < min_past:
        return None
    return candidate.isoformat()


class NineteenHzTableParser(HTMLParser):
    """Hardened stdlib HTML parser for 19hz.info Bay Area event tables."""

    def __init__(self) -> None:
        super().__init__()
        self.table_depth = 0
        self.in_tr = False
        self.in_td = False
        self.current_row: list[dict] = []
        self.current_cell_parts: list[str] = []
        self.current_cell_links: list[tuple[str, str]] = []
        self.active_href: str | None = None
        self.active_link_parts: list[str] = []
        self.rows: list[list[dict]] = []

    def _close_a(self) -> None:
        if self.active_href is not None:
            link_text = WS_RE.sub(" ", "".join(self.active_link_parts)).strip()
            if self.active_href:
                self.current_cell_links.append((self.active_href, link_text))
            self.active_href = None
            self.active_link_parts = []

    def _close_td(self) -> None:
        if not self.in_td:
            return
        self._close_a()
        self.in_td = False
        raw_text = "".join(self.current_cell_parts)
        lines = [WS_RE.sub(" ", line).strip() for line in raw_text.splitlines()]
        lines = [line for line in lines if line]
        self.current_row.append({
            "text": " ".join(lines),
            "lines": lines,
            "links": list(self.current_cell_links),
        })
        self.current_cell_parts = []
        self.current_cell_links = []

    def _close_tr(self) -> None:
        if not self.in_tr:
            return
        self._close_td()
        self.in_tr = False
        if len(self.current_row) >= 3 and DATE_MD_RE.search(self.current_row[0]["text"]):
            self.rows.append(self.current_row)
        self.current_row = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = dict(attrs)
        if t == "table":
            self.table_depth += 1
        elif self.table_depth >= 1 and t == "tr":
            if self.in_tr:
                self._close_tr()
            self.in_tr = True
            self.current_row = []
        elif self.in_tr and t == "td":
            if self.in_td:
                self._close_td()
            self.in_td = True
            self.current_cell_parts = []
            self.current_cell_links = []
            self.active_href = None
            self.active_link_parts = []
        elif self.in_td and t == "br":
            self.current_cell_parts.append("\n")
        elif self.in_td and t == "a":
            if self.active_href is not None:
                self._close_a()
            self.active_href = (attr_map.get("href") or "").strip()
            self.active_link_parts = []

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t == "a" and self.in_td:
            self._close_a()
        elif t == "td" and self.in_td:
            self._close_td()
        elif t == "tr" and self.in_tr:
            self._close_tr()
        elif t == "table" and self.table_depth > 0:
            self._close_tr()
            self.table_depth -= 1

    def handle_data(self, data: str) -> None:
        if not self.in_td:
            return
        self.current_cell_parts.append(data)
        if self.active_href is not None:
            self.active_link_parts.append(data)

    def close(self) -> None:
        self._close_tr()
        super().close()


def fetch_19hz_events(today: date) -> list[dict]:
    raw_bytes = http_get_bytes(
        NINETEEN_HZ_URL,
        headers={
            "User-Agent": "vidur.us-city-desk/1.0 (+https://vidur.us/sf/)",
            "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        },
        timeout=15,
    )
    raw_html = raw_bytes.decode("utf-8", errors="replace")

    parser = NineteenHzTableParser()
    parser.feed(raw_html)
    parser.close()

    events: list[dict] = []
    cutoff_past = today - timedelta(days=1)

    for row in parser.rows:
        date_cell = row[0]
        title_cell = row[1]
        tags_cell = row[2] if len(row) > 2 else {"text": "", "lines": [], "links": []}
        price_cell = row[3] if len(row) > 3 else {"text": "", "lines": [], "links": []}
        links_cell = row[5] if len(row) > 5 else (row[4] if len(row) > 4 else {"links": []})

        date_text = date_cell["text"]
        m_date = DATE_MD_RE.search(date_text)
        if not m_date:
            continue
        iso_date = resolve_month_day(m_date.group(1), int(m_date.group(2)), m_date.group(3), today)
        if not iso_date or iso_date < cutoff_past.isoformat():
            continue

        time_str = ""
        if len(date_cell["lines"]) > 1:
            time_str = date_cell["lines"][1]
        else:
            m_time = TIME_RE.search(date_text)
            if m_time:
                time_str = m_time.group(1)

        full_title_text = title_cell["text"]
        url = ""
        title = ""
        venue = ""
        city = "San Francisco"

        if title_cell["links"]:
            url = clean_url(title_cell["links"][0][0], base_url=NINETEEN_HZ_URL)
            title = clean_text(title_cell["links"][0][1], max_len=140)

        if " @ " in full_title_text:
            left, right = full_title_text.split(" @ ", 1)
            if not title:
                title = clean_text(left, max_len=140)
            right = right.strip()
            m_vc = VENUE_CITY_RE.match(right)
            if m_vc:
                venue = clean_text(m_vc.group(1), max_len=90)
                city = clean_text(m_vc.group(2), max_len=50)
            else:
                venue = clean_text(right, max_len=90)
        elif not title:
            title = clean_text(full_title_text, max_len=140)

        if not url and links_cell.get("links"):
            url = clean_url(links_cell["links"][0][0], base_url=NINETEEN_HZ_URL)
        if not url:
            url = NINETEEN_HZ_URL

        if not title:
            continue

        tags = [
            t.strip()
            for t in re.split(r"[,/|]", tags_cell["text"])
            if t.strip()
        ][:6]

        price = clean_text(price_cell["text"], max_len=45)
        summary_parts = [p for p in [venue, city, ", ".join(tags[:3])] if p]
        summary = " · ".join(summary_parts)

        events.append({
            "id": make_id("19hz", title, iso_date, venue),
            "title": title,
            "url": url,
            "date": iso_date,
            "time": time_str,
            "venue": venue or "TBA",
            "city": city,
            "tags": tags,
            "price": price,
            "source": "19hz",
            "cat": "ELECTRONIC",
            "summary": summary,
        })

    return events


def fetch_funcheap_events(today: date) -> list[dict]:
    xml_bytes = http_get_bytes(
        FUNCHEAP_URL,
        headers={
            "User-Agent": "vidur.us-city-desk/1.0 (+https://vidur.us/sf/)",
            "Accept": "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
        },
        timeout=15,
    )
    root = parse_xml_bytes(xml_bytes)

    events: list[dict] = []
    cutoff_past = today - timedelta(days=1)
    max_future = today + timedelta(days=365)

    for item in root.findall(".//item")[:50]:
        title = clean_text(item.findtext("title"), max_len=140)
        url = clean_url(item.findtext("link") or "", base_url=FUNCHEAP_URL)
        desc_raw = item.findtext("description") or ""
        desc = clean_text(desc_raw, max_len=185)
        pub_raw = item.findtext("pubDate") or ""
        if not title or not url:
            continue

        # Event date priority: leading M/D/YY: prefix -> slash date -> month-day -> pubDate -> today
        iso_date = None
        m_title_date = TITLE_SLASH_DATE_RE.match(title)
        if m_title_date:
            iso_date = resolve_numeric_date(
                int(m_title_date.group(1)),
                int(m_title_date.group(2)),
                m_title_date.group(3),
                today,
            )
            if iso_date:
                title = title[m_title_date.end():].strip()

        if not iso_date:
            m_slash = DATE_SLASH_RE.search(f"{title} {desc}")
            if m_slash:
                iso_date = resolve_numeric_date(
                    int(m_slash.group(1)),
                    int(m_slash.group(2)),
                    m_slash.group(3),
                    today,
                )

        if not iso_date:
            m_date = DATE_MD_RE.search(f"{title} {desc}")
            if m_date:
                iso_date = resolve_month_day(m_date.group(1), int(m_date.group(2)), m_date.group(3), today)

        if not iso_date and pub_raw:
            try:
                dt = parsedate_to_datetime(pub_raw)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                pub_date = dt.astimezone(PT).date()
                if pub_date <= max_future:
                    iso_date = pub_date.isoformat()
            except Exception:
                iso_date = today.isoformat()
        if not iso_date:
            iso_date = today.isoformat()
        if iso_date < cutoff_past.isoformat() or iso_date > max_future.isoformat():
            continue

        m_time = TIME_RE.search(f"{title} {desc}")
        time_str = m_time.group(1) if m_time else ""

        # Trailing "- FREE" / "- $10" beats incidental "$3 Shots" inside the title
        price = ""
        m_trail_price = TRAILING_PRICE_RE.search(title)
        if m_trail_price:
            matched_price = m_trail_price.group(1).strip()
            price = matched_price.upper() if matched_price.lower() == "free" else matched_price
            title = title[:m_trail_price.start()].strip()
        else:
            m_price = PRICE_RE.search(f"{title} {desc}")
            if m_price:
                matched_price = m_price.group(0)
                price = matched_price.upper() if matched_price.lower() == "free" else matched_price

        cats = [clean_text(c.text, max_len=30).strip("* ").strip() for c in item.findall("category") if c.text]
        tags = [c for c in cats if c and not PLACEHOLDER_TAG_RE.match(c)][:4]

        venue = "San Francisco"
        city = "San Francisco"
        if " | " in title:
            parts = [p.strip() for p in title.split(" | ") if p.strip()]
            if len(parts) >= 2:
                title = parts[0]
                venue = parts[-1]

        if venue == "San Francisco":
            m_venue = TRAILING_VENUE_RE.search(title)
            if m_venue:
                paren = clean_text(m_venue.group(1), max_len=60)
                if paren.lower() in GENERIC_SF_VENUE:
                    title = title[:m_venue.start()].strip()
                elif not NON_VENUE_PAREN_RE.match(paren):
                    venue = paren
                    title = title[:m_venue.start()].strip()

        if not title:
            continue

        events.append({
            "id": make_id("funcheap", title, iso_date, venue),
            "title": title,
            "url": url,
            "date": iso_date,
            "time": time_str,
            "venue": venue,
            "city": city,
            "tags": tags or ["SF Local"],
            "price": price,
            "source": "SF Funcheap",
            "cat": "SF",
            "summary": desc,
        })

    # Keep only the soonest upcoming occurrence per recurring Funcheap series
    events.sort(key=lambda e: (e["date"], e["title"].lower()))
    deduped_series: list[dict] = []
    seen_series: set[str] = set()
    today_iso = today.isoformat()
    upcoming = [e for e in events if e["date"] >= today_iso]
    ordered = upcoming + [e for e in events if e["date"] < today_iso]
    for ev in ordered:
        series_key = re.sub(r"[^a-z0-9]+", "", ev["title"].lower())[:52]
        if series_key in seen_series:
            continue
        seen_series.add(series_key)
        deduped_series.append(ev)
    deduped_series.sort(key=lambda e: (e["date"], e["title"].lower()))
    return deduped_series


def deduplicate_events(items: list[dict]) -> list[dict]:
    seen: set[str] = set()
    out: list[dict] = []
    for ev in items:
        key = f"{ev['date']}|{re.sub(r'[^a-z0-9]+', '', ev['title'].lower())[:48]}|{ev['source']}"
        if key in seen:
            continue
        seen.add(key)
        out.append(ev)
    return out


def load_existing_json(target: Path) -> dict:
    if not target.exists():
        return {}
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def write_json_atomic_if_changed(target: Path, payload: dict, existing: dict) -> bool:
    existing_body = {k: v for k, v in existing.items() if k != "updatedAt"}
    new_body = {k: v for k, v in payload.items() if k != "updatedAt"}
    if existing and existing_body == new_body:
        print(f"No content changes; skipping rewrite of {target}")
        return False

    serialized = json.dumps(payload, indent=2) + "\n"
    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=target.parent,
            prefix=f".{target.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = tmp.name
            tmp.write(serialized)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp_path, target)
        tmp_path = None
        return True
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


def main() -> None:
    today = datetime.now(PT).date()
    cutoff_past = (today - timedelta(days=1)).isoformat()
    target = Path(__file__).resolve().parent.parent / "events.json"
    existing = load_existing_json(target)
    existing_items = existing.get("items") if isinstance(existing.get("items"), list) else []

    existing_by_source: dict[str, list[dict]] = {}
    for ev in existing_items:
        if not isinstance(ev, dict) or str(ev.get("date") or "") < cutoff_past:
            continue
        src = str(ev.get("source") or "")
        if src == "SF Funcheap" and TITLE_SLASH_DATE_RE.match(str(ev.get("title") or "")):
            continue
        existing_by_source.setdefault(src, []).append(ev)

    collected: list[dict] = []
    any_fresh = False

    for label, fn in [("19hz", fetch_19hz_events), ("SF Funcheap", fetch_funcheap_events)]:
        try:
            fetched = fn(today)
            if fetched:
                print(f"Fetched {len(fetched):3d} events from {label}")
                collected.extend(fetched)
                any_fresh = True
            else:
                preserved = existing_by_source.get(label, [])
                print(f"Empty response from {label}; preserving {len(preserved)} existing events")
                collected.extend(preserved)
        except Exception as exc:
            preserved = existing_by_source.get(label, [])
            print(f"Skipping {label}: {exc} (preserving {len(preserved)} existing events)")
            collected.extend(preserved)

    if not collected or not any_fresh:
        print("No fresh SF events fetched; keeping existing events.json")
        return

    collected.sort(key=lambda e: (e["date"], e["source"], e["title"].lower()))
    deduped_all = deduplicate_events(collected)
    funcheap_items = [e for e in deduped_all if e["source"] == "SF Funcheap"][:25]
    other_items = [e for e in deduped_all if e["source"] != "SF Funcheap"]
    balanced = funcheap_items + other_items[: max(0, MAX_EVENTS - len(funcheap_items))]
    balanced.sort(key=lambda e: (e["date"], e["source"], e["title"].lower()))

    payload = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "items": balanced,
    }
    if write_json_atomic_if_changed(target, payload, existing):
        print(f"Wrote {len(balanced)} events to {target}")


if __name__ == "__main__":
    main()
