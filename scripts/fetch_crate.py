#!/usr/bin/env python3
"""Fetch YouTube UULF long-form live sets, live NTS Radio & Infinite Mixtapes,
and taste-ranked recent albums (balanced 40% EDM/UKG · 35% Psych/Indie · 25% Rap/Rage)
into crate.json."""

from __future__ import annotations

import html
import json
import os
import re
import tempfile
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

USER_AGENT = "vidur.us-crate-bot/2.0 (+https://vidur.us/crate/)"
MAX_RESPONSE_BYTES = 5 * 1024 * 1024
HTTP_RETRIES = 2
ITUNES_PACE_SECONDS = 0.35

# YouTube UULF playlists contain ONLY long-form uploads (natively excluding Shorts).
YOUTUBE_CHANNELS = [
    {
        "channel": "Boiler Room",
        "channelId": "UCGBpxWJr9FNOcFYA5GkKrMg",
        "playlistId": "UULFGBpxWJr9FNOcFYA5GkKrMg",
        "genre": "EDM / UKG",
        "limit": 4,
    },
    {
        "channel": "Cercle",
        "channelId": "UCPKT_csvP72boag0WoodUSg",
        "playlistId": "UULFPKT_csvP72boag0WoodUSg",
        "genre": "EDM / UKG",
        "limit": 4,
    },
    {
        "channel": "KEXP",
        "channelId": "UC3I2GFN_F8WudD_2jUZbojA",
        "playlistId": "UULF3I2GFN_F8WudD_2jUZbojA",
        "genre": "PSYCH / INDIE",
        "limit": 4,
    },
    {
        "channel": "NPR Music",
        "channelId": "UC4eYXhJI4-7wSWc8UNRwD4A",
        "playlistId": "UULF4eYXhJI4-7wSWc8UNRwD4A",
        "genre": "LIVE SET",
        "limit": 4,
    },
    {
        "channel": "COLORS",
        "channelId": "UC2Qw1dzXDBAZPwS7zm37g8g",
        "playlistId": "UULF2Qw1dzXDBAZPwS7zm37g8g",
        "genre": "RAP / R&B",
        "limit": 4,
    },
    {
        "channel": "Mixmag",
        "channelId": "UCQdCIr8NBgq5rWh8353o6AA",
        "playlistId": "UULFQdCIr8NBgq5rWh8353o6AA",
        "genre": "EDM / UKG",
        "limit": 4,
    },
]

# Live editorial RSS feeds for zero-hardcoded-artist album discovery
ALBUM_RSS_FEEDS = [
    {
        "name": "Pitchfork Reviews",
        "url": "https://pitchfork.com/feed/feed-album-reviews/rss",
        "default_genre": "PSYCH / INDIE",
        "limit": 18,
    },
    {
        "name": "Stereogum",
        "url": "https://www.stereogum.com/feed/",
        "default_genre": "PSYCH / INDIE",
        "limit": 18,
    },
    {
        "name": "EDM.com",
        "url": "https://edm.com/.rss/full/",
        "default_genre": "EDM / UKG",
        "limit": 18,
    },
    {
        "name": "Resident Advisor",
        "url": "https://ra.co/xml/rss.xml",
        "default_genre": "EDM / UKG",
        "limit": 18,
    },
    {
        "name": "The FADER",
        "url": "https://www.thefader.com/rss.xml",
        "default_genre": "RAP",
        "limit": 18,
    },
    {
        "name": "HotNewHipHop",
        "url": "https://www.hotnewhiphop.com/rss/news.xml",
        "default_genre": "RAP",
        "limit": 18,
    },
]

# Balanced 40% EDM/UKG · 35% Psych/Indie · 25% Rap (half Rage/Trap, half Melodic Hip-Hop)
ALBUM_QUOTAS = {
    "EDM / UKG": 6,
    "PSYCH / INDIE": 6,
    "RAGE / TRAP": 2,
    "RAP": 2,
}

# Weighted taste keywords per lane: (keyword, weight)
TASTE_RULES: dict[str, list[tuple[str, int]]] = {
    "EDM / UKG": [
        ("ukg", 8),
        ("uk garage", 8),
        ("garage", 6),
        ("speed garage", 8),
        ("house", 5),
        ("club", 4),
        ("rave", 6),
        ("breakbeat", 7),
        ("bass", 4),
        ("140", 5),
        ("techno", 5),
        ("jungle", 6),
        ("drum & bass", 6),
        ("dnb", 6),
        ("electronic", 3),
        ("dance", 3),
        ("dubstep", 5),
        ("prospa", 12),
        ("fred again", 12),
        ("kettama", 12),
        ("barry can't swim", 12),
        ("sammy virji", 12),
        ("notion", 9),
        ("baauer", 10),
        ("anotr", 11),
        ("james blake", 10),
        ("cesco", 10),
        ("dublon", 10),
        ("bicep", 9),
        ("four tet", 9),
        ("overmono", 10),
        ("salute", 9),
        ("interplanetary criminal", 10),
        ("nia archives", 9),
        ("jamie xx", 9),
        ("floating points", 9),
        ("kaytranada", 8),
        ("disclosure", 8),
    ],
    "PSYCH / INDIE": [
        ("psych", 7),
        ("psychedelic", 8),
        ("dream-pop", 8),
        ("dream pop", 8),
        ("shoegaze", 8),
        ("indie-dance", 8),
        ("indie dance", 8),
        ("synth-pop", 6),
        ("synth", 5),
        ("krautrock", 7),
        ("post-punk", 6),
        ("indie", 4),
        ("alternative", 3),
        ("rock", 2),
        ("tame impala", 12),
        ("night tapes", 12),
        ("parcels", 12),
        ("strfkr", 12),
        ("phoenix", 10),
        ("turnstile", 12),
        ("balu brigada", 12),
        ("royel otis", 11),
        ("khruangbin", 10),
        ("king gizzard", 10),
        ("magdalena bay", 10),
        ("men i trust", 9),
        ("beach house", 9),
        ("unknown mortal orchestra", 9),
        ("fontaines d.c.", 9),
        ("pond", 8),
        ("mgmt", 9),
        ("alvvays", 8),
    ],
    "RAGE / TRAP": [
        ("rage", 9),
        ("yeat", 14),
        ("slayr", 14),
        ("opium", 12),
        ("playboi carti", 13),
        ("ken carson", 13),
        ("destroy lonely", 13),
        ("homixide gang", 11),
        ("hypertrap", 12),
        ("pluggnb", 11),
        ("esdeekid", 13),
        ("osamason", 13),
        ("nettspend", 12),
        ("2hollis", 12),
        ("lucy bedroque", 12),
        ("fakemink", 11),
        ("xaviersobased", 11),
        ("lancey foux", 10),
        ("glokk40spaz", 10),
        ("che ", 9),
        ("underground rap", 9),
        ("underground trap", 9),
        ("dark trap", 8),
        ("trap", 4),
    ],
    "RAP": [
        ("baby keem", 13),
        ("kendrick", 12),
        ("kendrick lamar", 13),
        ("future", 9),
        ("travis scott", 10),
        ("don toliver", 10),
        ("skepta", 11),
        ("tyler, the creator", 9),
        ("vince staples", 9),
        ("denzel curry", 9),
        ("schoolboy q", 9),
        ("a$ap rocky", 9),
        ("asap rocky", 9),
        ("doechii", 9),
        ("little simz", 9),
        ("freddie gibbs", 9),
        ("hip-hop", 4),
        ("hip hop", 4),
        ("rap", 4),
    ],
}

# Preferred NTS Infinite Mixtapes aligned with Vidur's lanes
NTS_PREFERRED_SLUGS: dict[str, tuple[str, int]] = {
    "4-to-the-floor": ("EDM / UKG", 20),
    "rave": ("EDM / UKG", 19),
    "sheet-music": ("EDM / UKG", 15),
    "headbangers": ("EDM / UKG", 14),
    "poolside": ("PSYCH / INDIE", 18),
    "slow-focus": ("PSYCH / INDIE", 17),
    "expansions": ("PSYCH / INDIE", 16),
    "labyrinth": ("PSYCH / INDIE", 13),
    "rap-house": ("RAGE / TRAP", 19),
    "low-key": ("RAP", 17),
    "feelings": ("PSYCH / INDIE", 12),
    "the-tube": ("EDM / UKG", 12),
}

ATOM_NS = "{http://www.w3.org/2005/Atom}"
YT_NS = "{http://www.youtube.com/xml/schemas/2015}"
SCRIPT_STYLE_RE = re.compile(r"<(script|style)\b[^>]*>.*?</\1\s*>", re.IGNORECASE | re.DOTALL)
WS_RE = re.compile(r"\s+")
TAG_RE = re.compile(r"<[^>]+>")
ILLEGAL_XML_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")
BOILERPLATE_RE = re.compile(r"\s*The post\s+.+?\s+appeared first on\s+.*$", re.IGNORECASE)
YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")

MAX_RELEASE_AGE_DAYS = 550  # ~18 months
OFF_GENRE_PRIMARY = {
    "pop", "country", "holiday", "christmas", "soundtrack", "classical",
    "comedy", "children's music", "christian", "gospel", "k-pop", "latin",
    "latino", "música mexicana", "singer/songwriter", "folk", "spoken word",
    "anime", "j-pop", "easy listening", "vocal", "new age",
}
HARD_BLOCK_GENRE_PARTS = ("holiday", "christmas", "soundtrack", "comedy", "children", "classical", "spoken word")
SOFT_BLOCK_GENRE_PARTS = ("holiday", "christmas", "soundtrack", "country", "folk", "singer/songwriter")
LANE_ALLOWED_PRIMARY_GENRES: dict[str, set[str]] = {
    "EDM / UKG": {
        "electronic", "dance", "house", "techno", "drum & bass", "dubstep",
        "ambient", "trance", "garage", "breakbeat", "club", "downtempo",
    },
    "PSYCH / INDIE": {
        "alternative", "indie", "indie rock", "rock", "psychedelic", "punk",
        "shoegaze", "electronic", "britpop", "post-punk", "hard rock",
    },
    "RAGE / TRAP": {"hip-hop/rap", "hip-hop", "rap"},
    "RAP": {"hip-hop/rap", "hip-hop", "rap"},
}
COMPILATION_TITLE_RE = re.compile(
    r"\b(?:greatest\s+(?:[a-z]+\s+)?hits|very\s+best\s+of|best\s+of\b|essential\s+|anthology|collected\s+works|remastered\s+edition|\d{2}th\s+anniversary)\b",
    re.IGNORECASE,
)
NON_RELEASE_RSS_RE = re.compile(
    r"(?:^(?:watch|interview|tour|festival|obituary|r\.i\.p\.|rip)\b"
    r"|\b(?:best|top)\s+(?:[a-z0-9&'-]+\s+){0,3}(?:songs|albums|tracks|records|music)\s+of\b"
    r"|\byear\s+in\s+review\b"
    r"|\bdead\s+at\s+\d+\b"
    r"|\b(?:festival\s+lineup|tour\s+dates|public\s+domain)\b)",
    re.IGNORECASE,
)
ARTIST_STOPWORDS = {"the", "and", "feat", "ft", "with", "x"}
ARTIST_GENERIC_PREFIXES = {"dj", "mc", "lil", "big", "young", "dr", "mr", "ms", "st"}
TITLE_STOPWORDS = {
    "the", "a", "an", "of", "in", "on", "to", "and", "for", "at", "by", "with",
    "from", "is", "it", "my", "ep", "lp", "deluxe", "edition", "single", "album",
    "feat", "ft", "remix", "version", "live", "vol",
}
EDITORIAL_PREFIXES = {
    "watch", "listen", "stream", "review", "album review", "track review",
    "song review", "sunday review", "interview", "premiere", "video", "feature",
    "news", "editorial", "podcast", "guide", "opinion", "essay", "report",
    "breaking", "update", "exclusive",
}
TITLE_NOISE_RE = re.compile(
    r"\s*(?:\([^)]*\)|\[[^\]]*\]|-\s*(?:ep|single|deluxe(?:\s+edition)?))\s*",
    re.IGNORECASE,
)


def _ascii_fold(text: str | None) -> str:
    return (
        unicodedata.normalize("NFKD", text or "")
        .encode("ascii", "ignore")
        .decode("ascii")
        .lower()
    )


def is_recent_release(release_date: str | None, max_age_days: int = MAX_RELEASE_AGE_DAYS) -> bool:
    raw = str(release_date or "").strip()
    if not raw:
        return True
    try:
        if len(raw) >= 10 and raw[4] == "-" and raw[7] == "-":
            rel = date.fromisoformat(raw[:10])
        elif len(raw) >= 4 and raw[:4].isdigit():
            rel = date(int(raw[:4]), 7, 1)
        else:
            return True
    except ValueError:
        return True
    cutoff = datetime.now(timezone.utc).date() - timedelta(days=max_age_days)
    return rel >= cutoff


def is_compilation_title(title: str | None) -> bool:
    return bool(COMPILATION_TITLE_RE.search(str(title or "")))


def primary_genre_matches_lane(primary_genre: str | None, lane: str, artist_title_score: int = 0) -> bool:
    pg = str(primary_genre or "").strip().lower()
    if not pg:
        return True
    if artist_title_score >= 10:
        return not any(part in pg for part in HARD_BLOCK_GENRE_PARTS)
    if pg in OFF_GENRE_PRIMARY or any(part in pg for part in SOFT_BLOCK_GENRE_PARTS):
        return False
    allowed = LANE_ALLOWED_PRIMARY_GENRES.get(lane, set())
    if not allowed:
        return True
    return any(tok in pg for tok in allowed)


def _artist_tokens(name: str) -> list[str]:
    return [
        tok for tok in re.findall(r"[a-z0-9]+", _ascii_fold(name))
        if len(tok) >= 2 and tok not in ARTIST_STOPWORDS
    ]


def artist_tokens_match(expected_artist: str, found_artist: str) -> bool:
    exp_fold = _ascii_fold(expected_artist)
    fnd_fold = _ascii_fold(found_artist)
    exp_compact = re.sub(r"[^a-z0-9]+", "", exp_fold)
    fnd_compact = re.sub(r"[^a-z0-9]+", "", fnd_fold)
    if not exp_compact:
        return True
    if not fnd_compact:
        return False
    if exp_compact == fnd_compact:
        return True
    if (
        len(exp_compact) >= 4
        and len(fnd_compact) >= 4
        and (exp_compact in fnd_compact or fnd_compact in exp_compact)
    ):
        return True

    exp_tokens = _artist_tokens(expected_artist)
    fnd_tokens = _artist_tokens(found_artist)
    exp_non_prefix = [t for t in exp_tokens if t not in ARTIST_GENERIC_PREFIXES]
    fnd_non_prefix = [t for t in fnd_tokens if t not in ARTIST_GENERIC_PREFIXES]
    if exp_non_prefix:
        exp_tokens = exp_non_prefix
    if fnd_non_prefix:
        fnd_tokens = fnd_non_prefix

    if not exp_tokens:
        return True
    if not fnd_tokens:
        return False

    exp_set = set(exp_tokens)
    fnd_set = set(fnd_tokens)
    overlap = exp_set & fnd_set
    if not overlap or all(t.isdigit() for t in overlap):
        return False

    if len(exp_set) == 1:
        return len(overlap) == 1
    if len(exp_set) == 2:
        return len(overlap) == 2
    return (len(overlap) / len(exp_set) >= 0.6) or (
        len(fnd_set) >= 2 and fnd_set.issubset(exp_set)
    )


def _clean_title_parts(raw: str | None) -> tuple[str, set[str]]:
    base = str(raw or "").strip()
    stripped = TITLE_NOISE_RE.sub(" ", base).strip()
    folded = _ascii_fold(stripped if stripped else base)
    compact = re.sub(r"[^a-z0-9]+", "", folded)
    all_toks = [t for t in re.findall(r"[a-z0-9]+", folded) if t]
    meaningful = {t for t in all_toks if len(t) >= 2 and t not in TITLE_STOPWORDS}
    if not meaningful:
        meaningful = set(all_toks)
    return compact, meaningful


def title_tokens_match(expected_title: str, found_album: str, found_track: str = "") -> bool:
    exp_compact, exp_toks = _clean_title_parts(expected_title)
    if not exp_compact:
        return True

    for candidate in (found_album, found_track):
        if not candidate:
            continue
        cand_compact, cand_toks = _clean_title_parts(candidate)
        if not cand_compact:
            continue
        if exp_compact == cand_compact:
            return True
        if (
            min(len(exp_compact), len(cand_compact)) >= 4
            and (exp_compact in cand_compact or cand_compact in exp_compact)
        ):
            return True
        if not exp_toks or not cand_toks:
            continue
        overlap = exp_toks & cand_toks
        if len(exp_toks) == 1:
            if len(overlap) == 1 and len(next(iter(overlap))) >= 3:
                return True
        elif len(exp_toks) == 2:
            if len(overlap) == 2:
                return True
        else:
            if len(overlap) >= 2 and (len(overlap) / len(exp_toks) >= 0.5):
                return True
    return False


def normalize_artist_key(artist: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", _ascii_fold(artist))


def _compile_taste_rules() -> dict[str, list[tuple[re.Pattern[str], int]]]:
    compiled: dict[str, list[tuple[re.Pattern[str], int]]] = {}
    for genre, rules in TASTE_RULES.items():
        patterns: list[tuple[re.Pattern[str], int]] = []
        for raw_kw, weight in rules:
            kw = raw_kw.strip()
            if not kw:
                continue
            escaped = re.escape(kw)
            pat = re.compile(rf"(?<!\w){escaped}(?!\w)", re.IGNORECASE)
            patterns.append((pat, weight))
        compiled[genre] = patterns
    return compiled


COMPILED_TASTE_RULES = _compile_taste_rules()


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


def spotify_search_url(artist: str, title: str) -> str:
    q = urllib.parse.quote(f"{artist} {title}".strip())
    return f"https://open.spotify.com/search/{q}"


def apple_search_url(artist: str, title: str) -> str:
    q = urllib.parse.quote(f"{artist} {title}".strip())
    return f"https://music.apple.com/us/search?term={q}"


def clean_text(raw: str | None, max_len: int = 140) -> str:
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


def upgrade_artwork(url: str | None) -> str:
    safe = sanitize_url(url)
    if not safe:
        return ""
    return re.sub(r"\d+x\d+bb\.(jpg|png|webp)", "300x300bb.jpg", safe)


def http_get_bytes(url: str, timeout: int = 12) -> bytes:
    last_exc: Exception | None = None
    for attempt in range(HTTP_RETRIES + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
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


def http_get_json(url: str, timeout: int = 12) -> dict | list:
    return json.loads(http_get_bytes(url, timeout=timeout).decode("utf-8", errors="replace"))


def parse_xml_bytes(xml_bytes: bytes) -> ET.Element:
    if xml_bytes.startswith(b"\xef\xbb\xbf"):
        xml_bytes = xml_bytes[3:]
    text = xml_bytes.decode("utf-8", errors="replace").lstrip("\ufeff")
    text = ILLEGAL_XML_RE.sub("", text).lstrip()
    return ET.fromstring(text.encode("utf-8"))


def normalize_utc_iso(raw: str | None) -> str:
    now = datetime.now(timezone.utc)
    if not raw or not raw.strip():
        return now.isoformat()
    val = raw.strip()
    dt: datetime | None = None
    try:
        dt = datetime.fromisoformat(val.replace("Z", "+00:00"))
    except Exception:
        try:
            dt = parsedate_to_datetime(val)
        except Exception:
            return now.isoformat()
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    dt = dt.astimezone(timezone.utc)
    if dt > now:
        dt = now
    return dt.isoformat()


def parse_rss_release_date(raw: str | None) -> str:
    if not raw or not raw.strip():
        return ""
    val = raw.strip()
    try:
        dt = parsedate_to_datetime(val)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).date().isoformat()
    except Exception:
        pass
    try:
        dt = datetime.fromisoformat(val.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).date().isoformat()
    except Exception:
        return val[:10] if re.match(r"^\d{4}-\d{2}-\d{2}", val) else ""


# ---------- 1. YouTube Live Sets (UULF Long-Form Only) ----------


def fetch_youtube_channel(cfg: dict) -> list[dict]:
    feed_url = f"https://www.youtube.com/feeds/videos.xml?playlist_id={urllib.parse.quote(cfg['playlistId'], safe='')}"
    xml_bytes = http_get_bytes(feed_url)
    root = parse_xml_bytes(xml_bytes)

    items: list[dict] = []
    for entry in root.findall(f"{ATOM_NS}entry")[: cfg["limit"]]:
        video_id = (entry.findtext(f"{YT_NS}videoId") or "").strip()
        title = clean_text(entry.findtext(f"{ATOM_NS}title"), max_len=130)
        published_raw = (
            entry.findtext(f"{ATOM_NS}published")
            or entry.findtext(f"{ATOM_NS}updated")
            or ""
        )
        if not YOUTUBE_ID_RE.match(video_id) or not title:
            continue
        published = normalize_utc_iso(published_raw)
        items.append(
            {
                "id": f"yt:{video_id}",
                "videoId": video_id,
                "title": title,
                "channel": cfg["channel"],
                "genre": cfg["genre"],
                "publishedAt": published,
                "thumbnail": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
                "watchUrl": f"https://www.youtube.com/watch?v={video_id}",
                "embedUrl": f"https://www.youtube-nocookie.com/embed/{video_id}?rel=0",
            }
        )
    return items


def fallback_youtube_sets() -> list[dict]:
    samples = [
        ("JUDUC87VuPU", "KETTAMA | Boiler Room: London", "Boiler Room", "EDM / UKG", "2025-09-03T18:00:00+00:00"),
        ("zWx1FSYpTQQ", "Sammy Virji | Boiler Room: Denver", "Boiler Room", "EDM / UKG", "2025-01-15T18:00:00+00:00"),
        ("c0-hvjV2A5Y", "Fred again.. | Boiler Room: London", "Boiler Room", "EDM / UKG", "2022-07-29T18:00:00+00:00"),
        ("sLcvUGn_4VM", "Sammy Virji — Energetic UKG & Bassline Set Live From DJ Mag HQ", "DJ Mag", "EDM / UKG", "2023-08-18T17:00:00+00:00"),
        ("-5EQIiabJvk", "Kaytranada | Boiler Room Montreal DJ Set", "Boiler Room", "EDM / UKG", "2013-07-04T18:00:00+00:00"),
        ("RvRhUHTV_8k", "Ben Böhmer live above Cappadocia in Turkey for Cercle", "Cercle", "EDM / UKG", "2020-09-07T16:00:00+00:00"),
        ("q4xKvHANqjk", "Khruangbin — Full Performance (Live on KEXP)", "KEXP", "PSYCH / INDIE", "2018-05-15T17:00:00+00:00"),
        ("wb0fW8yQCHc", "King Gizzard & The Lizard Wizard — Full Performance (Live on KEXP)", "KEXP", "PSYCH / INDIE", "2019-09-24T17:00:00+00:00"),
        ("ferZnZ0_rSM", "Anderson .Paak & The Free Nationals: NPR Music Tiny Desk Concert", "NPR Music", "LIVE SET", "2016-08-22T15:00:00+00:00"),
        ("QrR_gm6RqCo", "Mac Miller: NPR Music Tiny Desk Concert", "NPR Music", "LIVE SET", "2018-08-06T15:00:00+00:00"),
        ("c56t7upa8Bk", "Jorja Smith — Blue Lights | A COLORS SHOW", "COLORS", "RAP / R&B", "2018-03-08T16:00:00+00:00"),
        ("sCNlt5nvSI8", "FKJ live at Salar de Uyuni in Bolivia for Cercle", "Cercle", "EDM / UKG", "2019-02-25T16:00:00+00:00"),
    ]
    return [
        {
            "id": f"yt:{vid}",
            "videoId": vid,
            "title": title,
            "channel": channel,
            "genre": genre,
            "publishedAt": pub,
            "thumbnail": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
            "watchUrl": f"https://www.youtube.com/watch?v={vid}",
            "embedUrl": f"https://www.youtube-nocookie.com/embed/{vid}?rel=0",
        }
        for vid, title, channel, genre, pub in samples
    ]


# ---------- 2. Taste Classifier & Scorer ----------


def score_taste(text: str, default_genre: str | None = None) -> tuple[str, int]:
    """Classify text into one of the 4 display genres and return (genre, score)."""
    scores: dict[str, int] = {g: 0 for g in TASTE_RULES}

    for genre, rules in COMPILED_TASTE_RULES.items():
        for pattern, weight in rules:
            if pattern.search(text):
                scores[genre] += weight

    # Pick highest-scoring genre (break ties with RAGE/TRAP > EDM/UKG > PSYCH/INDIE > RAP)
    priority = ("RAGE / TRAP", "EDM / UKG", "PSYCH / INDIE", "RAP")
    best_genre = max(priority, key=lambda g: (scores[g], -priority.index(g)))
    best_score = scores[best_genre]

    if best_score == 0 and default_genre in ALBUM_QUOTAS:
        return default_genre, 1
    return best_genre, best_score


# ---------- 3. Live NTS Radio & Infinite Mixtapes ----------


def fetch_nts_live_channels() -> list[dict]:
    data = http_get_json("https://www.nts.live/api/v2/live", timeout=10)
    results = (data.get("results") or []) if isinstance(data, dict) else []
    stream_map = {
        "1": "https://stream-relay-geo.ntslive.net/stream",
        "2": "https://stream-relay-geo.ntslive.net/stream2",
    }

    channels: list[dict] = []
    for ch in results:
        if not isinstance(ch, dict):
            continue
        ch_num = str(ch.get("channel_name") or "").strip()
        if ch_num not in stream_map:
            continue
        now = ch.get("now") if isinstance(ch.get("now"), dict) else {}
        broadcast_title = clean_text(now.get("broadcast_title"), max_len=90) or f"NTS {ch_num} Live Broadcast"
        embeds = now.get("embeds") if isinstance(now.get("embeds"), dict) else {}
        details = embeds.get("details") if isinstance(embeds.get("details"), dict) else {}
        desc = clean_text(details.get("description"), max_len=120)
        genre_tags = [
            g.get("value", "")
            for g in (details.get("genres") or [])
            if isinstance(g, dict) and g.get("value")
        ]
        media = details.get("media") if isinstance(details.get("media"), dict) else {}
        artwork = sanitize_url(
            media.get("picture_medium_large")
            or media.get("picture_large")
            or media.get("background_medium_large")
            or ""
        )
        genre, _ = score_taste(f"{broadcast_title} {desc} {' '.join(genre_tags)}", default_genre="EDM / UKG")
        subtitle = desc or (" · ".join(genre_tags[:3]) if genre_tags else f"Live on NTS Radio Channel {ch_num}")

        channels.append(
            {
                "id": f"nts:live-{ch_num}",
                "title": f"NTS {ch_num} Live · {broadcast_title}",
                "subtitle": subtitle,
                "slug": f"live-{ch_num}",
                "genre": genre,
                "isLiveChannel": True,
                "artwork": artwork,
                "streamUrl": stream_map[ch_num],
                "url": f"https://www.nts.live/{ch_num}",
                "source": "NTS Radio Live",
            }
        )
    return channels


def fetch_nts_mixtapes(limit: int = 8) -> list[dict]:
    data = http_get_json("https://www.nts.live/api/v2/mixtapes", timeout=10)
    results = (data.get("results") or []) if isinstance(data, dict) else []

    scored: list[tuple[int, dict]] = []
    for row in results:
        if not isinstance(row, dict):
            continue
        slug = (row.get("slug") or "").strip()
        title = clean_text(row.get("name"), max_len=70)
        subtitle = clean_text(row.get("subtitle") or row.get("description"), max_len=120)
        stream_url = sanitize_url(row.get("audio_stream_endpoint"))
        if not slug or not title or not stream_url:
            continue

        media = row.get("media") if isinstance(row.get("media"), dict) else {}
        artwork = sanitize_url(
            media.get("picture_medium_large")
            or media.get("picture_large")
            or media.get("animation_large_landscape")
            or ""
        )

        if slug in NTS_PREFERRED_SLUGS:
            genre, bonus = NTS_PREFERRED_SLUGS[slug]
            _, kw_score = score_taste(f"{title} {subtitle}", default_genre=genre)
            total_score = bonus + kw_score
        else:
            genre, total_score = score_taste(f"{title} {subtitle}", default_genre="EDM / UKG")

        quoted_slug = urllib.parse.quote(slug, safe="")
        scored.append(
            (
                total_score,
                {
                    "id": f"nts:mixtape-{slug}",
                    "title": title,
                    "subtitle": subtitle or "24/7 curated NTS Infinite Mixtape",
                    "slug": slug,
                    "genre": genre,
                    "isLiveChannel": False,
                    "artwork": artwork,
                    "streamUrl": stream_url,
                    "url": f"https://www.nts.live/infinite-mixtapes/{quoted_slug}",
                    "source": "NTS Infinite Mixtapes",
                },
            )
        )

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in scored[:limit]]


def fallback_nts_mixes() -> list[dict]:
    """8 real NTS Infinite Mixtapes with real stream & web URLs for offline fallback."""
    rows = [
        (
            "4-to-the-floor",
            "4 To The Floor",
            "House, UKG, and techno club cuts around the clock.",
            "EDM / UKG",
            "https://stream-mixtape-geo.ntslive.net/mixtape5",
        ),
        (
            "rave",
            "Rave",
            "Breakbeat, jungle, UKG, and high-BPM club euphoria.",
            "EDM / UKG",
            "https://stream-mixtape-geo.ntslive.net/mixtape23",
        ),
        (
            "poolside",
            "Poolside",
            "Balearic, boogie, and sun-drenched psych-pop.",
            "PSYCH / INDIE",
            "https://stream-mixtape-geo.ntslive.net/mixtape",
        ),
        (
            "slow-focus",
            "Slow Focus",
            "Meditative, beatless ambient, dream-pop, and drone.",
            "PSYCH / INDIE",
            "https://stream-mixtape-geo.ntslive.net/mixtape2",
        ),
        (
            "expansions",
            "Expansions",
            "Jazz, psych-funk, and cosmic mind-expanding grooves.",
            "PSYCH / INDIE",
            "https://stream-mixtape-geo.ntslive.net/mixtape6",
        ),
        (
            "rap-house",
            "Rap House",
            "808s, underground trap, rage, and rap cuts.",
            "RAGE / TRAP",
            "https://stream-mixtape-geo.ntslive.net/mixtape22",
        ),
        (
            "low-key",
            "Low Key",
            "Keeping it simple with lo-fi hip-hop and straight-up R&B.",
            "RAP",
            "https://stream-mixtape-geo.ntslive.net/mixtape3",
        ),
        (
            "sheet-music",
            "Sheet Music",
            "Broken beat, 140 bass, and percussive club rhythms.",
            "EDM / UKG",
            "https://stream-mixtape-geo.ntslive.net/mixtape35",
        ),
    ]
    return [
        {
            "id": f"nts:mixtape-{slug}",
            "title": title,
            "subtitle": subtitle,
            "slug": slug,
            "genre": genre,
            "isLiveChannel": False,
            "artwork": "",
            "streamUrl": stream_url,
            "url": f"https://www.nts.live/infinite-mixtapes/{urllib.parse.quote(slug, safe='')}",
            "source": "NTS Infinite Mixtapes",
        }
        for slug, title, subtitle, genre, stream_url in rows
    ]


# ---------- 4. Live New Releases (Zero Hardcoded Artist Queries) ----------


def lookup_album_preview(collection_id: str) -> tuple[str, str]:
    """Fetch first track previewUrl & trackName for an Apple Music / iTunes collection ID."""
    try:
        time.sleep(ITUNES_PACE_SECONDS)
        url = f"https://itunes.apple.com/lookup?id={urllib.parse.quote(collection_id, safe='')}&entity=song&limit=3"
        data = http_get_json(url, timeout=8)
        results = (data.get("results") or []) if isinstance(data, dict) else []
        for row in results:
            if not isinstance(row, dict):
                continue
            preview = sanitize_url(row.get("previewUrl"))
            if row.get("wrapperType") == "track" and preview:
                return preview, clean_text(row.get("trackName"), 80)
    except Exception:
        pass
    return "", ""


def enrich_via_itunes(
    query: str,
    expected_artist: str = "",
    expected_title: str = "",
    target_lane: str = "",
    require_recent: bool = True,
) -> dict | None:
    """Enrich an RSS-discovered release via iTunes Search API with strict artist/title/genre/recency checks."""
    try:
        time.sleep(ITUNES_PACE_SECONDS)
        q = urllib.parse.urlencode({"term": query, "media": "music", "entity": "song", "limit": "6"})
        data = http_get_json(f"https://itunes.apple.com/search?{q}", timeout=8)
        results = (data.get("results") or []) if isinstance(data, dict) else []
        for row in results:
            if not isinstance(row, dict) or row.get("wrapperType") != "track":
                continue
            artist = clean_text(row.get("artistName"), 80)
            title = clean_text(row.get("collectionName") or row.get("trackName"), 100)
            track_name = clean_text(row.get("trackName"), 80)
            if not artist or not title:
                continue
            if expected_artist and not artist_tokens_match(expected_artist, artist):
                continue
            if expected_title and not title_tokens_match(expected_title, title, track_name):
                continue
            if is_compilation_title(title):
                continue
            release_date = (row.get("releaseDate") or "")[:10]
            if require_recent and release_date and not is_recent_release(release_date):
                continue
            primary_genre = clean_text(row.get("primaryGenreName"), 40)
            _, art_score = score_taste(f"{artist} {title}")
            if target_lane and not primary_genre_matches_lane(primary_genre, target_lane, art_score):
                continue
            return {
                "collectionId": str(row.get("collectionId") or row.get("trackId") or "").strip(),
                "artist": artist,
                "title": title,
                "releaseDate": release_date,
                "artworkUrl": upgrade_artwork(row.get("artworkUrl100")),
                "previewUrl": sanitize_url(row.get("previewUrl")),
                "previewTrack": track_name,
                "appleMusicUrl": sanitize_url(row.get("collectionViewUrl")) or apple_search_url(artist, title),
                "primaryGenre": primary_genre,
            }
    except Exception:
        pass
    return None


def fetch_apple_charts_candidates() -> list[dict]:
    url = "https://rss.applemarketingtools.com/api/v2/us/music/most-played/50/albums.json"
    data = http_get_json(url, timeout=12)
    feed = data.get("feed") if isinstance(data, dict) else None
    results = (feed.get("results") or []) if isinstance(feed, dict) else []

    candidates: list[dict] = []
    for row in results:
        if not isinstance(row, dict):
            continue
        artist = clean_text(row.get("artistName"), 80)
        title = clean_text(row.get("name"), 100)
        if not artist or not title:
            continue
        if is_compilation_title(title):
            continue
        genre_names = [
            g.get("name", "")
            for g in (row.get("genres") or [])
            if isinstance(g, dict) and g.get("name") and g.get("name").lower() != "music"
        ]
        joined_genres = " ".join(genre_names)
        genre, score = score_taste(f"{artist} {title} {joined_genres}")
        if score <= 0:
            continue
        _, artist_score = score_taste(f"{artist} {title}")
        primary_genre = genre_names[0] if genre_names else ""
        if primary_genre and not primary_genre_matches_lane(primary_genre, genre, artist_score):
            continue
        if artist_score < 10 and any(
            gn.lower() in OFF_GENRE_PRIMARY or any(part in gn.lower() for part in SOFT_BLOCK_GENRE_PARTS)
            for gn in genre_names
        ):
            continue
        release_date = (row.get("releaseDate") or "")[:10]
        if release_date and score < 10 and not is_recent_release(release_date):
            continue
        candidates.append(
            {
                "id": f"alb:{row.get('id') or (artist + '-' + title).lower()}",
                "collectionId": str(row.get("id") or "").strip(),
                "artist": artist,
                "title": title,
                "genre": genre,
                "score": score,
                "releaseDate": release_date,
                "artworkUrl": upgrade_artwork(row.get("artworkUrl100")),
                "previewUrl": "",
                "previewTrack": "",
                "appleMusicUrl": sanitize_url(row.get("url")) or apple_search_url(artist, title),
                "spotifySearchUrl": spotify_search_url(artist, title),
                "source": "Apple Music Charts",
                "needsItunesLookup": True,
                "needsItunesSearch": False,
            }
        )
    return candidates


def extract_artist_from_review_url(item_url: str, rel_title: str) -> str:
    """Recover artist name from album review URL slugs like /reviews/albums/<artist>-<title>/."""
    if not item_url:
        return ""
    try:
        path = urllib.parse.urlsplit(item_url.strip()).path.lower()
    except Exception:
        return ""
    if "/review" not in path and "/album" not in path:
        return ""
    title_slug = re.sub(r"[^a-z0-9]+", "-", _ascii_fold(rel_title)).strip("-")
    if len(title_slug) < 3:
        return ""
    seg = _ascii_fold(path.rstrip("/").rsplit("/", 1)[-1])
    seg = re.sub(r"^\d+-", "", seg)
    suffix = f"-{title_slug}"
    if seg.endswith(suffix):
        artist_slug = seg[: -len(suffix)].strip("-")
        if artist_slug:
            return artist_slug.replace("-", " ")
    return ""


def parse_rss_release_title(raw_title: str, item_url: str = "") -> tuple[str, str]:
    """Extract (artist, release_title) from common music press RSS headlines."""
    title = clean_text(raw_title, max_len=140)
    title = re.sub(
        r"(?::\s*|\s*[\(\[]\s*)(?:listen|stream|watch|review)\s*[\)\]]?\s*$",
        "",
        title,
        flags=re.IGNORECASE,
    ).strip()

    # Pitchfork / editorial style: "Artist: Album Title"
    if ": " in title:
        left, right = title.split(": ", 1)
        left_clean = left.strip()
        if (
            2 <= len(left_clean) <= 45
            and 2 <= len(right) <= 80
            and left_clean.lower() not in EDITORIAL_PREFIXES
            and not re.search(r"\b(?:19|20)\d{2}\b", left_clean)
        ):
            return left_clean, right.strip(" \"'“”‘’")

    # Dash / em-dash style: "Artist - Title" or "Artist — Title"
    for sep in (" — ", " – ", " - "):
        if sep in title:
            left, right = title.split(sep, 1)
            if 2 <= len(left) <= 45 and 2 <= len(right) <= 80:
                return left.strip(), right.strip(" \"'“”‘’")

    # News headline with quoted release: 'Yeat Drops New Album "LYFESTYLE"' or ‘The Middle’
    m = re.match(
        r"^([A-Z0-9][^\"“”‘’]{1,40}?)\s+(?:Drops?|Releases?|Shares?|Unveils?|Announces?|Debuts?|Premieres?|Returns With)\b.*?(?:[\"“]([^\"”]{2,65})[\"”]|‘([^’]{2,65})’)",
        title,
        flags=re.IGNORECASE,
    )
    if m:
        quoted = (m.group(2) or m.group(3) or "").strip()
        if quoted:
            return m.group(1).strip(), quoted

    artist = extract_artist_from_review_url(item_url, title) if item_url else ""
    return artist, title


def fetch_rss_feed_candidates(cfg: dict) -> list[dict]:
    xml_bytes = http_get_bytes(cfg["url"], timeout=10)
    root = parse_xml_bytes(xml_bytes)

    raw_items = root.findall(".//item")
    if not raw_items:
        raw_items = root.findall(f".//{ATOM_NS}entry")

    candidates: list[dict] = []
    for node in raw_items[: cfg["limit"]]:
        raw_title = (
            node.findtext("title")
            or node.findtext(f"{ATOM_NS}title")
            or ""
        )
        cleaned_raw = clean_text(raw_title, max_len=140)
        if NON_RELEASE_RSS_RE.search(cleaned_raw):
            continue
        item_url = (node.findtext("link") or "").strip()
        if not item_url:
            for el in node.findall(f"{ATOM_NS}link"):
                href = (el.attrib.get("href") or "").strip()
                if href and el.attrib.get("rel", "alternate") == "alternate":
                    item_url = href
                    break
        desc = (
            node.findtext("description")
            or node.findtext(f"{ATOM_NS}summary")
            or ""
        )
        cats = [clean_text(c.text, 40) for c in node.findall("category") if c.text]
        pub = (
            node.findtext("pubDate")
            or node.findtext(f"{ATOM_NS}published")
            or node.findtext(f"{ATOM_NS}updated")
            or ""
        )

        artist, rel_title = parse_rss_release_title(cleaned_raw, item_url)
        if not rel_title or is_compilation_title(rel_title):
            continue
        if not artist and len(rel_title.split()) > 6:
            continue

        # Skip obvious non-release listicles/tour news unless strongly matched
        full_text = f"{artist} {rel_title} {clean_text(desc, 200)} {' '.join(cats)}"
        genre, score = score_taste(full_text, default_genre=cfg["default_genre"])
        if not artist and score < 8:
            continue

        search_query = f"{artist} {rel_title}".strip() if artist else rel_title
        candidates.append(
            {
                "id": "",
                "collectionId": "",
                "artist": artist or cfg["name"],
                "expectedArtist": artist,
                "expectedTitle": rel_title,
                "title": rel_title,
                "searchQuery": search_query,
                "genre": genre,
                "score": score + (2 if artist else 0),
                "releaseDate": parse_rss_release_date(pub),
                "artworkUrl": "",
                "previewUrl": "",
                "previewTrack": "",
                "appleMusicUrl": apple_search_url(artist, rel_title),
                "spotifySearchUrl": spotify_search_url(artist, rel_title),
                "source": cfg["name"],
                "needsItunesLookup": False,
                "needsItunesSearch": True,
            }
        )
    return candidates


def fallback_albums() -> list[dict]:
    """Exact 6 EDM/UKG · 6 PSYCH/INDIE · 2 RAGE/TRAP (Yeat, slayr) · 2 RAP (Baby Keem, Kendrick)."""
    samples = [
        # 6 EDM / UKG (~40%)
        ("Prospa", "Free Your Mind", "EDM / UKG", "2026-03-14", "Free Your Mind"),
        ("Barry Can't Swim", "When Will We Land?", "EDM / UKG", "2023-10-20", "Sunsleeper"),
        ("Fred again..", "ten days", "EDM / UKG", "2024-09-06", "places to be"),
        ("KETTAMA", "Archangel", "EDM / UKG", "2025-10-03", "Pretty Green Eyes"),
        ("Sammy Virji", "Same Day Cleaning", "EDM / UKG", "2025-09-19", "If U Need It"),
        ("ANOTR", "On A Trip", "EDM / UKG", "2025-01-31", "How You Feel"),
        # 6 PSYCH / INDIE (~35%)
        ("Tame Impala", "The Slow Rush", "PSYCH / INDIE", "2020-02-14", "Is It True"),
        ("Night Tapes", "assisted memories", "PSYCH / INDIE", "2024-06-07", "drifting"),
        ("Parcels", "Day/Night", "PSYCH / INDIE", "2021-11-05", "Free"),
        ("STRFKR", "Parallel Realms", "PSYCH / INDIE", "2024-03-01", "Together Forever"),
        ("Turnstile", "NEVER ENOUGH", "PSYCH / INDIE", "2025-06-06", "NEVER ENOUGH"),
        ("Balu Brigada", "Find A Way", "PSYCH / INDIE", "2024-07-12", "So Cold"),
        # 2 RAGE / TRAP (~12.5%)
        ("Yeat", "LYFESTYLE", "RAGE / TRAP", "2024-10-18", "STFU"),
        ("slayr", "HALF BLOOD", "RAGE / TRAP", "2025-05-16", "OPIUM"),
        # 2 RAP (~12.5%)
        ("Baby Keem", "The Melodic Blue", "RAP", "2021-09-10", "family ties"),
        ("Kendrick Lamar", "GNX", "RAP", "2024-11-22", "tv off"),
    ]
    out: list[dict] = []
    for idx, (artist, title, genre, rel, track) in enumerate(samples, start=1):
        out.append(
            {
                "id": f"alb:sample-{idx}",
                "artist": artist,
                "title": title,
                "genre": genre,
                "releaseDate": rel,
                "artworkUrl": "",
                "previewUrl": "",
                "previewTrack": track,
                "appleMusicUrl": apple_search_url(artist, title),
                "spotifySearchUrl": spotify_search_url(artist, title),
                "source": "Curated Crate",
            }
        )
    return out


def build_balanced_albums(
    candidates: list[dict],
    existing_albums: list[dict] | None = None,
    failed_sources: set[str] | None = None,
) -> tuple[list[dict], bool]:
    """Enrich top candidates per lane via iTunes & enforce 6 EDM/UKG · 6 PSYCH/INDIE · 2 RAGE/TRAP · 2 RAP."""
    existing_list = [a for a in (existing_albums or []) if isinstance(a, dict)]
    if not candidates:
        if existing_list:
            return existing_list, False
        return fallback_albums(), True

    buckets: dict[str, list[dict]] = {g: [] for g in ALBUM_QUOTAS}
    for cand in candidates:
        g = cand.get("genre")
        if g in buckets:
            buckets[g].append(cand)

    failed_src_set = failed_sources or set()
    cached_by_col_id: dict[str, dict] = {}
    cached_by_key: dict[tuple[str, str], dict] = {}
    existing_by_genre: dict[str, list[dict]] = {g: [] for g in ALBUM_QUOTAS}
    for alb in existing_list:
        alb_artist_lc = str(alb.get("artist") or "").strip().lower()
        alb_title = str(alb.get("title") or "")
        if is_compilation_title(alb_title):
            continue
        g = alb.get("genre")
        src = str(alb.get("source") or "")
        alb_rel_date = str(alb.get("releaseDate") or "").strip()
        is_fallback = src == "Curated Crate"
        is_recent = not alb_rel_date or is_recent_release(alb_rel_date)
        if (
            g in existing_by_genre
            and not is_fallback
            and is_recent
            and (src in failed_src_set or not buckets[g])
        ):
            existing_by_genre[g].append(alb)
        if (alb.get("artworkUrl") or alb.get("previewUrl")) and (is_fallback or is_recent):
            raw_id = str(alb.get("id") or "")
            if raw_id.startswith("alb:"):
                cid = raw_id.removeprefix("alb:")
                if cid and not cid.startswith("sample-"):
                    cached_by_col_id[cid] = alb
            key = (alb_artist_lc, alb_title.lower())
            if key[0] and key[1]:
                cached_by_key[key] = alb

    final_albums: list[dict] = []
    seen_keys: set[str] = set()
    seen_artists: set[str] = set()
    fallbacks_by_genre: dict[str, list[dict]] = {g: [] for g in ALBUM_QUOTAS}
    for fb in fallback_albums():
        fallbacks_by_genre[fb["genre"]].append(fb)

    for genre, quota in ALBUM_QUOTAS.items():
        # Rank candidates by taste score descending
        ranked = sorted(
            buckets[genre],
            key=lambda c: (c.get("score", 0), c.get("releaseDate", "")),
            reverse=True,
        )
        selected_for_genre: list[dict] = []
        enriched_attempts = 0

        for cand in ranked:
            if len(selected_for_genre) >= quota or enriched_attempts >= quota * 3:
                break

            cand_artist_key = normalize_artist_key(cand.get("artist", ""))
            if cand_artist_key and cand_artist_key in seen_artists:
                continue

            enriched_attempts += 1
            artist = cand["artist"]
            title = cand["title"]
            artwork = cand.get("artworkUrl", "")
            preview_url = cand.get("previewUrl", "")
            preview_track = cand.get("previewTrack", "")
            release_date = cand.get("releaseDate", "")
            apple_url = cand.get("appleMusicUrl") or apple_search_url(artist, title)
            col_id = cand.get("collectionId", "")

            cached = (
                (cached_by_col_id.get(col_id) if col_id else None)
                or cached_by_key.get((artist.lower(), title.lower()))
            )

            if cand.get("needsItunesLookup") and col_id:
                if cached and cached.get("previewUrl"):
                    preview_url = sanitize_url(cached.get("previewUrl"))
                    preview_track = cached.get("previewTrack") or preview_track
                else:
                    preview_url, preview_track = lookup_album_preview(col_id)
            elif cand.get("needsItunesSearch"):
                if (
                    cached
                    and (cached.get("artworkUrl") or cached.get("previewUrl"))
                    and (not cached.get("releaseDate") or is_recent_release(cached.get("releaseDate")))
                ):
                    cached_id = str(cached.get("id") or "")
                    if cached_id.startswith("alb:") and not cached_id.startswith("alb:sample-"):
                        col_id = cached_id.removeprefix("alb:") or col_id
                    artist = cached.get("artist") or artist
                    title = cached.get("title") or title
                    artwork = sanitize_url(cached.get("artworkUrl")) or artwork
                    preview_url = sanitize_url(cached.get("previewUrl")) or preview_url
                    preview_track = cached.get("previewTrack") or preview_track
                    release_date = cached.get("releaseDate") or release_date
                    apple_url = sanitize_url(cached.get("appleMusicUrl")) or apple_url
                else:
                    hit = enrich_via_itunes(
                        cand.get("searchQuery") or f"{artist} {title}",
                        expected_artist=cand.get("expectedArtist", ""),
                        expected_title=cand.get("expectedTitle", ""),
                        target_lane=genre,
                        require_recent=True,
                    )
                    if not hit:
                        continue
                    col_id = hit["collectionId"] or col_id
                    artist = hit["artist"]
                    title = hit["title"]
                    artwork = hit["artworkUrl"] or artwork
                    preview_url = hit["previewUrl"] or preview_url
                    preview_track = hit["previewTrack"] or preview_track
                    release_date = hit["releaseDate"] or release_date
                    apple_url = hit["appleMusicUrl"] or apple_url
                    # Re-verify genre with iTunes metadata if needed
                    re_genre, re_score = score_taste(
                        f"{artist} {title} {hit.get('primaryGenre', '')}",
                        default_genre=genre,
                    )
                    if re_score >= 10 and re_genre != genre:
                        # Keep in its stronger lane only if it still matches or skip misclassified
                        if genre == "RAGE / TRAP" and re_genre != "RAGE / TRAP":
                            continue

            artist_key = normalize_artist_key(artist)
            dedup_key = f"{artist.lower()}::{title.lower()}"
            if dedup_key in seen_keys or (artist_key and artist_key in seen_artists):
                continue
            seen_keys.add(dedup_key)
            if artist_key:
                seen_artists.add(artist_key)

            selected_for_genre.append(
                {
                    "id": f"alb:{col_id or re.sub(r'[^a-z0-9]+', '-', dedup_key).strip('-')}",
                    "artist": artist,
                    "title": title,
                    "genre": genre,
                    "releaseDate": release_date,
                    "artworkUrl": artwork,
                    "previewUrl": preview_url,
                    "previewTrack": preview_track,
                    "appleMusicUrl": apple_url,
                    "spotifySearchUrl": spotify_search_url(artist, title),
                    "source": cand.get("source", "Live Crate"),
                }
            )

        # Backfill under-filled lane from existing live albums first (outage-only), then hardcoded fallbacks
        for prev in existing_by_genre[genre]:
            if len(selected_for_genre) >= quota:
                break
            prev_artist = str(prev.get("artist") or "")
            prev_artist_key = normalize_artist_key(prev_artist)
            dedup_key = f"{prev_artist.lower()}::{str(prev.get('title') or '').lower()}"
            if dedup_key in seen_keys or (prev_artist_key and prev_artist_key in seen_artists):
                continue
            seen_keys.add(dedup_key)
            if prev_artist_key:
                seen_artists.add(prev_artist_key)
            selected_for_genre.append(prev)

        for fb in fallbacks_by_genre[genre]:
            if len(selected_for_genre) >= quota:
                break
            fb_artist = fb["artist"]
            fb_title = fb["title"]
            fb_artist_key = normalize_artist_key(fb_artist)
            dedup_key = f"{fb_artist.lower()}::{fb_title.lower()}"
            if dedup_key in seen_keys or (fb_artist_key and fb_artist_key in seen_artists):
                continue
            entry = dict(fb)
            if not entry.get("artworkUrl") or not entry.get("previewUrl"):
                cached_fb = cached_by_key.get((fb_artist.lower(), fb_title.lower()))
                if cached_fb and (cached_fb.get("artworkUrl") or cached_fb.get("previewUrl")):
                    cached_id = str(cached_fb.get("id") or "")
                    if cached_id.startswith("alb:") and not cached_id.startswith("alb:sample-"):
                        entry["id"] = cached_id
                    entry["artworkUrl"] = sanitize_url(cached_fb.get("artworkUrl")) or entry.get("artworkUrl", "")
                    entry["previewUrl"] = sanitize_url(cached_fb.get("previewUrl")) or entry.get("previewUrl", "")
                    entry["previewTrack"] = cached_fb.get("previewTrack") or entry.get("previewTrack", "")
                    entry["releaseDate"] = cached_fb.get("releaseDate") or entry.get("releaseDate", "")
                    entry["appleMusicUrl"] = sanitize_url(cached_fb.get("appleMusicUrl")) or entry.get("appleMusicUrl", "")
                else:
                    hit = enrich_via_itunes(
                        f"{fb_artist} {fb_title}",
                        expected_artist=fb_artist,
                        expected_title=fb_title,
                        target_lane="",
                        require_recent=False,
                    )
                    if hit:
                        if hit.get("collectionId"):
                            entry["id"] = f"alb:{hit['collectionId']}"
                        entry["artworkUrl"] = hit["artworkUrl"] or entry.get("artworkUrl", "")
                        entry["previewUrl"] = hit["previewUrl"] or entry.get("previewUrl", "")
                        entry["previewTrack"] = hit["previewTrack"] or entry.get("previewTrack", "")
                        entry["releaseDate"] = hit["releaseDate"] or entry.get("releaseDate", "")
                        entry["appleMusicUrl"] = hit["appleMusicUrl"] or entry.get("appleMusicUrl", "")
            seen_keys.add(dedup_key)
            if fb_artist_key:
                seen_artists.add(fb_artist_key)
            selected_for_genre.append(entry)

        final_albums.extend(selected_for_genre)

    return final_albums, False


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
    target = Path(__file__).resolve().parent.parent / "crate.json"
    existing = load_existing_json(target)
    existing_mode = str(existing.get("sourceMode") or "")
    existing_yt = [x for x in (existing.get("youtubeSets") or []) if isinstance(x, dict)]
    existing_nts = [x for x in (existing.get("ntsMixes") or []) if isinstance(x, dict)]
    existing_albums = [x for x in (existing.get("albums") or []) if isinstance(x, dict)]

    # 1. YouTube UULF long-form sets
    existing_yt_by_channel: dict[str, list[dict]] = {}
    for item in existing_yt:
        existing_yt_by_channel.setdefault(str(item.get("channel") or ""), []).append(item)

    yt_sets: list[dict] = []
    yt_fresh = False
    for cfg in YOUTUBE_CHANNELS:
        try:
            fetched = fetch_youtube_channel(cfg)
            if fetched:
                yt_sets.extend(fetched)
                yt_fresh = True
                print(f"Fetched {len(fetched)} YouTube sets from {cfg['channel']}")
            else:
                preserved = existing_yt_by_channel.get(cfg["channel"], [])
                yt_sets.extend(preserved)
                print(f"Empty YouTube response for {cfg['channel']}; preserving {len(preserved)} existing sets")
        except Exception as exc:
            preserved = existing_yt_by_channel.get(cfg["channel"], [])
            yt_sets.extend(preserved)
            print(f"Skipping YouTube {cfg['channel']}: {exc} (preserving {len(preserved)} existing sets)")

    yt_fallback_used = False
    if yt_sets:
        yt_sets.sort(key=lambda x: str(x.get("publishedAt") or ""), reverse=True)
    elif existing_yt:
        yt_sets = existing_yt
    else:
        print("Using fallback YouTube sets (offline or restricted network).")
        yt_sets = fallback_youtube_sets()
        yt_fallback_used = True

    # 2. Live NTS Radio & Infinite Mixtapes
    existing_nts_live = [x for x in existing_nts if x.get("isLiveChannel") is True]
    existing_nts_mixes = [x for x in existing_nts if x.get("isLiveChannel") is not True]

    nts_mixes: list[dict] = []
    nts_fresh = False
    try:
        live_channels = fetch_nts_live_channels()
        if live_channels:
            nts_mixes.extend(live_channels)
            nts_fresh = True
            print(f"Fetched {len(live_channels)} live NTS Radio channels")
        else:
            nts_mixes.extend(existing_nts_live)
    except Exception as exc:
        nts_mixes.extend(existing_nts_live)
        print(f"Skipping NTS live channels: {exc} (preserving {len(existing_nts_live)} existing)")

    try:
        mixtapes = fetch_nts_mixtapes(limit=8)
        if mixtapes:
            nts_mixes.extend(mixtapes)
            nts_fresh = True
            print(f"Fetched {len(mixtapes)} NTS Infinite Mixtapes")
        else:
            nts_mixes.extend(existing_nts_mixes)
    except Exception as exc:
        nts_mixes.extend(existing_nts_mixes)
        print(f"Skipping NTS Infinite Mixtapes: {exc} (preserving {len(existing_nts_mixes)} existing)")

    nts_fallback_used = False
    if not nts_mixes:
        if existing_nts:
            nts_mixes = existing_nts
        else:
            print("Using fallback NTS Infinite Mixtapes (offline or restricted network).")
            nts_mixes = fallback_nts_mixes()
            nts_fallback_used = True

    # 3. Live New Releases (Apple Music Charts + 6 Editorial RSS Feeds -> iTunes Enrichment -> 6/6/2/2 Quota)
    raw_candidates: list[dict] = []
    failed_album_sources: set[str] = set()
    try:
        apple_cands = fetch_apple_charts_candidates()
        if apple_cands:
            raw_candidates.extend(apple_cands)
        else:
            failed_album_sources.add("Apple Music Charts")
        print(f"Fetched {len(apple_cands)} Apple Music Charts candidates")
    except Exception as exc:
        failed_album_sources.add("Apple Music Charts")
        print(f"Skipping Apple Music Charts: {exc}")

    for feed_cfg in ALBUM_RSS_FEEDS:
        try:
            rss_cands = fetch_rss_feed_candidates(feed_cfg)
            if rss_cands:
                raw_candidates.extend(rss_cands)
            else:
                failed_album_sources.add(feed_cfg["name"])
            print(f"Fetched {len(rss_cands)} candidates from {feed_cfg['name']}")
        except Exception as exc:
            failed_album_sources.add(feed_cfg["name"])
            print(f"Skipping {feed_cfg['name']}: {exc}")

    albums_fresh = bool(raw_candidates)
    albums, albums_fallback_used = build_balanced_albums(
        raw_candidates,
        existing_albums=existing_albums,
        failed_sources=failed_album_sources,
    )
    if albums_fallback_used:
        print("Using fallback albums (offline or restricted network).")

    any_fresh = yt_fresh or nts_fresh or albums_fresh
    all_fallback = yt_fallback_used and nts_fallback_used and albums_fallback_used

    if existing_mode == "live" and (all_fallback or not any_fresh):
        print("Outage detected with no fresh live Crate data; preserving existing live crate.json")
        return

    payload = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "sourceMode": "fallback" if all_fallback else "live",
        "youtubeSets": yt_sets,
        "ntsMixes": nts_mixes,
        "albums": albums,
    }

    if write_json_atomic_if_changed(target, payload, existing):
        genre_counts: dict[str, int] = {}
        for alb in albums:
            g = alb["genre"]
            genre_counts[g] = genre_counts.get(g, 0) + 1

        print(
            f"Wrote {target} ({len(yt_sets)} YouTube sets, "
            f"{len(nts_mixes)} NTS mixes, {len(albums)} albums {genre_counts}; mode={payload['sourceMode']})"
        )


if __name__ == "__main__":
    main()
