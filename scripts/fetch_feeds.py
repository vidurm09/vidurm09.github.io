#!/usr/bin/env python3
"""Fetch free RSS feeds for F1, NFL, and EDM/Rap/Psych Rock releases into feeds.json."""

from __future__ import annotations

import html
import json
import re
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

FEEDS = [
    {"url": "https://www.autosport.com/rss/f1/news/", "cat": "F1", "tag": "FORMULA 1", "source": "Autosport", "limit": 3},
    {"url": "https://www.espn.com/espn/rss/nfl/news", "cat": "NFL", "tag": "NFL", "source": "ESPN NFL", "limit": 3},
    {"url": "https://edm.com/.rss/full/", "cat": "MUSIC", "tag": "NEW MUSIC · EDM", "source": "EDM.com", "limit": 2},
    {"url": "https://pitchfork.com/feed/feed-album-reviews/rss", "cat": "MUSIC", "tag": "ALBUM REVIEW", "source": "Pitchfork", "limit": 3},
    {"url": "https://daily.bandcamp.com/feed", "cat": "MUSIC", "tag": "NEW RELEASE", "source": "Bandcamp Daily", "limit": 2},
]

TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")
BOILERPLATE_RE = re.compile(
    r"(\s*The post\s+.*$|\s*Read full story on the Bandcamp Daily\s*\.?$)",
    re.IGNORECASE,
)


def clean_url(raw: str) -> str:
    url = raw.strip()
    if "?" not in url:
        return url
    base, query = url.split("?", 1)
    kept = [p for p in query.split("&") if p and not p.lower().startswith("utm_")]
    return f"{base}?{'&'.join(kept)}" if kept else base


def clean_text(raw: str | None, max_len: int = 165) -> str:
    if not raw:
        return ""
    text = WS_RE.sub(" ", html.unescape(TAG_RE.sub(" ", raw))).strip()
    text = BOILERPLATE_RE.sub("", text).strip()
    if len(text) > max_len:
        text = text[: max_len - 1].rsplit(" ", 1)[0] + "…"
    return text


def infer_music_tag(default_tag: str, title: str, deck: str) -> str:
    blob = f"{title} {deck}".lower()
    if any(k in blob for k in ("psych", "krautrock", "shoegaze", "fuzz", "stoner", "neo-psych")):
        return "NEW MUSIC · PSYCH ROCK"
    if any(k in blob for k in ("rap", "hip-hop", "hip hop", "mc ", "mixtape", "trap")):
        return "NEW MUSIC · RAP"
    if any(k in blob for k in ("edm", "house", "techno", "drum & bass", "dnb", "electronic", "dubstep", "synth")):
        return "NEW MUSIC · EDM"
    return default_tag


def parse_pubdate(raw: str | None) -> str:
    if not raw:
        return datetime.now(timezone.utc).isoformat()
    try:
        dt = parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat()
    except Exception:
        return datetime.now(timezone.utc).isoformat()


def fetch_feed(cfg: dict) -> list[dict]:
    req = urllib.request.Request(cfg["url"], headers={"User-Agent": "vidur.us-feed-bot/1.0"})
    with urllib.request.urlopen(req, timeout=12) as resp:
        xml_bytes = resp.read()
    root = ET.fromstring(xml_bytes)

    items = []
    # Support RSS <item> and Atom <entry>
    entries = root.findall(".//item") or root.findall(".//{http://www.w3.org/2005/Atom}entry")
    for entry in entries[: cfg["limit"]]:
        title = clean_text(
            entry.findtext("title") or entry.findtext("{http://www.w3.org/2005/Atom}title"),
            max_len=120,
        )
        link = entry.findtext("link")
        if not link:
            link_el = entry.find("{http://www.w3.org/2005/Atom}link")
            link = link_el.attrib.get("href", "") if link_el is not None else ""
        desc = clean_text(
            entry.findtext("description")
            or entry.findtext("{http://www.w3.org/2005/Atom}summary")
            or entry.findtext("{http://www.w3.org/2005/Atom}content"),
            max_len=165,
        )
        pub = parse_pubdate(
            entry.findtext("pubDate")
            or entry.findtext("{http://www.w3.org/2005/Atom}updated")
            or entry.findtext("{http://www.w3.org/2005/Atom}published")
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
            "url": clean_url(link),
            "publishedAt": pub,
        })
    return items


def main() -> None:
    collected: list[dict] = []
    for cfg in FEEDS:
        try:
            collected.extend(fetch_feed(cfg))
        except Exception as exc:
            print(f"Skipping {cfg['source']}: {exc}")

    if not collected:
        print("No feed items fetched; keeping existing feeds.json")
        return

    collected.sort(key=lambda x: x["publishedAt"], reverse=True)
    out = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "items": collected[:12],
    }
    target = Path(__file__).resolve().parent.parent / "feeds.json"
    target.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(out['items'])} items to {target}")


if __name__ == "__main__":
    main()
