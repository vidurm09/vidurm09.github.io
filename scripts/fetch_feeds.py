#!/usr/bin/env python3
"""Fetch curated RSS/Atom feeds for F1, NFL, Music, Tech, and SF into feeds.json."""

from __future__ import annotations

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
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

ATOM_NS = "{http://www.w3.org/2005/Atom}"
DC_NS = "{http://purl.org/dc/elements/1.1/}"
CONTENT_NS = "{http://purl.org/rss/1.0/modules/content/}"

MAX_TOTAL_ITEMS = 150
DEFAULT_FEED_LIMIT = 14
MAX_RESPONSE_BYTES = 5 * 1024 * 1024
HTTP_RETRIES = 2

FEEDS = [
    # F1
    {"url": "https://www.autosport.com/rss/f1/news/", "cat": "F1", "tag": "FORMULA 1", "source": "Autosport", "limit": 14},
    {"url": "https://www.the-race.com/feed/", "cat": "F1", "tag": "FORMULA 1", "source": "The Race", "limit": 14},
    {"url": "https://www.motorsport.com/rss/f1/news/", "cat": "F1", "tag": "FORMULA 1", "source": "Motorsport", "limit": 14},
    # NFL
    {"url": "https://www.espn.com/espn/rss/nfl/news", "cat": "NFL", "tag": "NFL", "source": "ESPN NFL", "limit": 14},
    {"url": "https://www.theringer.com/rss/nfl/index.xml", "cat": "NFL", "tag": "NFL", "source": "The Ringer", "limit": 14},
    {"url": "https://profootballtalk.nbcsports.com/feed/", "cat": "NFL", "tag": "NFL", "source": "ProFootballTalk", "limit": 14},
    # MUSIC
    {"url": "https://edm.com/.rss/full/", "cat": "MUSIC", "tag": "NEW MUSIC · EDM", "source": "EDM.com", "limit": 12},
    {"url": "https://pitchfork.com/feed/feed-album-reviews/rss", "cat": "MUSIC", "tag": "ALBUM REVIEW", "source": "Pitchfork", "limit": 14},
    {"url": "https://daily.bandcamp.com/feed", "cat": "MUSIC", "tag": "NEW RELEASE", "source": "Bandcamp Daily", "limit": 12},
    {"url": "https://www.stereogum.com/feed/", "cat": "MUSIC", "tag": "MUSIC", "source": "Stereogum", "limit": 12},
    {"url": "https://www.brooklynvegan.com/feed/", "cat": "MUSIC", "tag": "MUSIC", "source": "BrooklynVegan", "limit": 12},
    {"url": "https://ra.co/xml/rss.xml", "cat": "MUSIC", "tag": "ELECTRONIC", "source": "Resident Advisor", "limit": 12},
    # TECH
    {"url": "https://hackaday.com/blog/feed/", "cat": "TECH", "tag": "HARDWARE", "source": "Hackaday", "limit": 14},
    {"url": "https://blog.adafruit.com/feed/", "cat": "TECH", "tag": "MAKER · TECH", "source": "Adafruit", "limit": 14},
    {"url": "https://hnrss.org/frontpage", "cat": "TECH", "tag": "TECH", "source": "Hacker News", "limit": 15},
    # SF
    {"url": "https://missionlocal.org/feed/", "cat": "SF", "tag": "SAN FRANCISCO", "source": "Mission Local", "limit": 14},
    {"url": "https://www.sfgate.com/bayarea/feed/Bay-Area-News-429.php", "cat": "SF", "tag": "BAY AREA", "source": "SFGATE", "limit": 14},
]

SCRIPT_STYLE_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1\s*>", re.IGNORECASE | re.DOTALL)
TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")
ILLEGAL_XML_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")
BOILERPLATE_RE = re.compile(
    r"(\s*The post\s+.+?\s+appeared first on\s+.*$|\s*Read full story on the Bandcamp Daily\s*\.?$|\s*Comments\s*$)",
    re.IGNORECASE,
)

PSYCH_TAG_RE = re.compile(
    r"\b(?:psych(?:edelic)?|krautrock|shoegaze|fuzz|stoner|neo-psych)\b",
    re.IGNORECASE,
)
RAP_TAG_RE = re.compile(
    r"\b(?:rap|hip-hop|hip hop|mc|mixtape|trap)\b",
    re.IGNORECASE,
)
EDM_TAG_RE = re.compile(
    r"\b(?:edm|house|techno|drum\s*&\s*bass|dnb|electronic|dubstep|synth|club|rave)\b",
    re.IGNORECASE,
)

TRACKING_PARAMS = {
    "fbclid",
    "gclid",
    "mc_cid",
    "mc_eid",
    "ref",
    "ref_src",
    "source",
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


def clean_url(raw: str | None, base_url: str = "") -> str:
    url = sanitize_url(raw, base_url=base_url)
    if not url:
        return ""
    try:
        parts = urllib.parse.urlsplit(url)
        query_pairs = urllib.parse.parse_qsl(parts.query, keep_blank_values=False)
        kept = [
            (k, v)
            for k, v in query_pairs
            if not k.lower().startswith("utm_") and k.lower() not in TRACKING_PARAMS
        ]
        new_query = urllib.parse.urlencode(kept)
        return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, new_query, ""))
    except Exception:
        return ""


def url_dedup_key(url: str) -> str:
    try:
        parts = urllib.parse.urlsplit(url.strip())
        host = parts.netloc.lower().removeprefix("www.")
        path = parts.path.rstrip("/") or "/"
        query = parts.query
        return f"{host}{path}?{query}" if query else f"{host}{path}"
    except Exception:
        return url.strip().lower()


def clean_text(raw: str | None, max_len: int = 175) -> str:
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


def infer_music_tag(default_tag: str, title: str, deck: str) -> str:
    blob = f"{title} {deck}"
    if PSYCH_TAG_RE.search(blob):
        return "NEW MUSIC · PSYCH ROCK"
    if RAP_TAG_RE.search(blob):
        return "NEW MUSIC · RAP"
    if EDM_TAG_RE.search(blob):
        return "NEW MUSIC · EDM"
    return default_tag


def parse_pubdate(raw: str | None) -> str:
    now = datetime.now(timezone.utc)
    default_dt = now - timedelta(days=7)
    if not raw:
        return default_dt.isoformat()
    val = raw.strip()
    if not val:
        return default_dt.isoformat()

    dt: datetime | None = None
    try:
        dt = parsedate_to_datetime(val)
    except Exception:
        dt = None

    if dt is None:
        try:
            iso_val = val.replace("Z", "+00:00")
            dt = datetime.fromisoformat(iso_val)
        except Exception:
            return default_dt.isoformat()

    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    dt = dt.astimezone(timezone.utc)
    if dt > now:
        dt = now
    return dt.isoformat()


def http_get_bytes(url: str, headers: dict[str, str], timeout: int = 14) -> bytes:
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


def extract_link(entry: ET.Element) -> str:
    link = entry.findtext("link")
    if link and link.strip():
        return link.strip()
    atom_links = entry.findall(f"{ATOM_NS}link")
    for el in atom_links:
        rel = el.attrib.get("rel", "alternate")
        href = el.attrib.get("href", "").strip()
        if rel == "alternate" and href:
            return href
    for el in atom_links:
        href = el.attrib.get("href", "").strip()
        if href:
            return href
    guid = entry.findtext("guid")
    if guid and guid.strip().startswith(("http://", "https://")):
        return guid.strip()
    return ""


def fetch_feed(cfg: dict) -> list[dict]:
    xml_bytes = http_get_bytes(
        cfg["url"],
        headers={
            "User-Agent": "vidur.us-feed-bot/2.0 (+https://vidur.us)",
            "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
        },
        timeout=14,
    )
    root = parse_xml_bytes(xml_bytes)

    entries = root.findall(".//item") or root.findall(f".//{ATOM_NS}entry")
    limit = int(cfg.get("limit", DEFAULT_FEED_LIMIT))
    items: list[dict] = []

    for entry in entries[:limit]:
        title = clean_text(
            entry.findtext("title") or entry.findtext(f"{ATOM_NS}title"),
            max_len=130,
        )
        link = clean_url(extract_link(entry), base_url=cfg["url"])
        desc = clean_text(
            entry.findtext("description")
            or entry.findtext(f"{ATOM_NS}summary")
            or entry.findtext(f"{ATOM_NS}content")
            or entry.findtext(f"{CONTENT_NS}encoded"),
            max_len=175,
        )
        pub = parse_pubdate(
            entry.findtext("pubDate")
            or entry.findtext(f"{DC_NS}date")
            or entry.findtext(f"{ATOM_NS}published")
            or entry.findtext(f"{ATOM_NS}updated")
        )
        if not title or not link:
            continue
        tag = infer_music_tag(cfg["tag"], title, desc) if cfg["cat"] == "MUSIC" else cfg["tag"]
        items.append({
            "cat": cfg["cat"],
            "tag": tag,
            "source": cfg["source"],
            "title": title,
            "deck": desc,
            "url": link,
            "publishedAt": pub,
        })
    return items


def deduplicate(items: list[dict]) -> list[dict]:
    seen_urls: set[str] = set()
    seen_titles: set[str] = set()
    unique: list[dict] = []
    for item in items:
        ukey = url_dedup_key(item["url"])
        tkey = re.sub(r"[^a-z0-9]+", "", item["title"].lower())[:64]
        if ukey in seen_urls or (tkey and tkey in seen_titles):
            continue
        seen_urls.add(ukey)
        if tkey:
            seen_titles.add(tkey)
        unique.append(item)
    return unique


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
    target = Path(__file__).resolve().parent.parent / "feeds.json"
    existing = load_existing_json(target)
    existing_items = existing.get("items") if isinstance(existing.get("items"), list) else []

    existing_by_source: dict[tuple[str, str], list[dict]] = {}
    for item in existing_items:
        if isinstance(item, dict):
            key = (str(item.get("source") or ""), str(item.get("cat") or ""))
            existing_by_source.setdefault(key, []).append(item)

    collected: list[dict] = []
    any_fresh = False
    for cfg in FEEDS:
        key = (cfg["source"], cfg["cat"])
        try:
            fetched = fetch_feed(cfg)
            if fetched:
                print(f"Fetched {len(fetched):2d} items from {cfg['source']} ({cfg['cat']})")
                collected.extend(fetched)
                any_fresh = True
            else:
                preserved = existing_by_source.get(key, [])
                print(f"Empty response from {cfg['source']}; preserving {len(preserved)} existing items")
                collected.extend(preserved)
        except Exception as exc:
            preserved = existing_by_source.get(key, [])
            print(f"Skipping {cfg['source']}: {exc} (preserving {len(preserved)} existing items)")
            collected.extend(preserved)

    if not collected or not any_fresh:
        print("No fresh feed items fetched; keeping existing feeds.json")
        return

    collected.sort(key=lambda x: x["publishedAt"], reverse=True)
    deduped = deduplicate(collected)[:MAX_TOTAL_ITEMS]

    out = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "items": deduped,
    }
    if write_json_atomic_if_changed(target, out, existing):
        print(f"Wrote {len(out['items'])} deduplicated items to {target}")


if __name__ == "__main__":
    main()
