#!/usr/bin/env python3
"""Build Skyward's static editorial site from content fragments.

No third-party dependencies: posts are HTML fragments plus metadata, and this
script wraps them in the shared shell, generates category hubs and writes the
sitemap. Cloudflare serves the output directly from website/.
"""
from __future__ import annotations

import html
import json
import re
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONTENT = ROOT / "content"
BLOG_CONTENT = CONTENT / "blog"
TEMPLATES = Path(__file__).resolve().parent / "templates"
WEBSITE = ROOT / "website"
BASE = "https://skyward.landonringeisen.workers.dev"
OG_IMAGE = BASE + "/og-image.jpg"
OG_IMAGE_ALT = (
    "Skyward share card: an airliner on final approach at night beside a control tower, "
    "with the headline The whole sky, one scope."
)
MIN_WORDS = 700
MAX_WORDS = 1100

CATEGORIES = {
    "atc-basics": {
        "name": "ATC Basics",
        "description": "How air traffic control works, what the voices on the radio are doing, and how to read the symbols and phrases behind the traffic picture.",
    },
    "flight-tracking": {
        "name": "Flight Tracking",
        "description": "Practical guides to callsigns, ADS-B, aircraft identification and the reasons a flight is not moving when the schedule says it should.",
    },
    "airport-operations": {
        "name": "Airport Operations",
        "description": "Runways, taxiways, weather, restrictions and the ground-side systems that determine how an airport actually moves aircraft.",
    },
    "airport-guides": {
        "name": "Airport Guides",
        "description": "Field guides to major airports: runway layouts, terminal geography, ATC roles and the best places to watch the operation.",
    },
}


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def template(name: str) -> str:
    return read(TEMPLATES / name)


def fill(text: str, **values: object) -> str:
    for key, value in values.items():
        text = text.replace("{{" + key + "}}", str(value))
    return text


def strip_tags(value: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", value)).strip()


def word_count(value: str) -> int:
    return len(re.findall(r"[A-Za-z0-9][A-Za-z0-9'’.-]*", strip_tags(value)))


def slugify(value: str) -> str:
    value = re.sub(r"<[^>]+>", "", value)
    value = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return value or "section"


def display_date(value: str) -> str:
    parsed = date.fromisoformat(value)
    return f"{parsed.strftime('%b')} {parsed.day}, {parsed.year}"


def add_heading_ids(body: str) -> tuple[str, list[tuple[str, str]]]:
    sections: list[tuple[str, str]] = []
    used: set[str] = set()

    def replace(match: re.Match[str]) -> str:
        inner = match.group(1)
        label = strip_tags(inner)
        ident = slugify(label)
        if ident in used:
            n = 2
            while f"{ident}-{n}" in used:
                n += 1
            ident = f"{ident}-{n}"
        used.add(ident)
        sections.append((ident, label))
        return f'<h2 id="{ident}">{inner}</h2>'

    return re.sub(r"<h2(?:\s[^>]*)?>(.*?)</h2>", replace, body, flags=re.S), sections


def toc_html(sections: list[tuple[str, str]]) -> str:
    if len(sections) < 2:
        return ""
    items = "".join(f'<li><a href="#{html.escape(ident)}">{html.escape(label)}</a></li>' for ident, label in sections)
    return f'<nav class="toc" aria-label="In this guide"><p>In this guide</p><ol>{items}</ol></nav>'


def post_card(post: dict, featured: bool = False) -> str:
    category = CATEGORIES[post["category"]]["name"]
    category_slug = post["category"]
    reading = max(1, round(word_count(post["body"]) / 220))
    cls = "blog-card featured" if featured else "blog-card"
    return (
        f'<article class="{cls}">'
        f'<a href="/blog/{html.escape(post["slug"])}">'
        f'<p class="card-kicker">{html.escape(category)}</p>'
        f'<h3>{html.escape(post["title"])}</h3>'
        f'<p>{html.escape(post["description"])}</p>'
        f'<span class="card-meta">{reading} min read · {html.escape(display_date(post["date"]))}</span>'
        f'</a></article>'
    )


def related_card(post: dict) -> str:
    category = CATEGORIES[post["category"]]["name"]
    return (
        f'<a class="related-card" href="/blog/{html.escape(post["slug"])}">'
        f'<span>{html.escape(category)}</span>'
        f'<b>{html.escape(post["title"])}</b>'
        f'<small>{word_count(post["body"])} words · {html.escape(display_date(post["date"]))}</small>'
        f'</a>'
    )


def category_card(slug: str, count: int) -> str:
    category = CATEGORIES[slug]
    return (
        f'<a class="category-card" href="/blog/category/{slug}">'
        f'<span>{count:02d} guides</span>'
        f'<h3>{html.escape(category["name"])}</h3>'
        f'<p>{html.escape(category["description"])}</p>'
        f'<b>Explore the collection →</b></a>'
    )


def breadcrumb_schema(items: list[tuple[str, str]]) -> dict:
    return {
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": i, "name": name, "item": BASE + path}
            for i, (name, path) in enumerate(items, 1)
        ],
    }


def base_page(
    *,
    title: str,
    description: str,
    canonical_path: str,
    body: str,
    schema: dict | list,
    body_class: str,
    og_type: str = "website",
    extra_head: str = "",
) -> str:
    canonical = BASE + canonical_path
    return fill(
        template("blog-base.html"),
        TITLE=title,
        DESCRIPTION=html.escape(description),
        CANONICAL=canonical,
        OG_TYPE=og_type,
        OG_TITLE=html.escape(title),
        OG_DESCRIPTION=html.escape(description),
        OG_IMAGE=OG_IMAGE,
        OG_IMAGE_ALT=html.escape(OG_IMAGE_ALT),
        SCHEMA=json.dumps(schema, ensure_ascii=False, separators=(",", ":")),
        BODY=body,
        BODY_CLASS=body_class,
        EXTRA_HEAD=extra_head,
    )


def validate(posts: list[dict], pages: list[dict]) -> None:
    seen: set[str] = set()
    for post in posts:
        required = ("slug", "title", "description", "category", "date", "body", "related", "keywords")
        missing = [key for key in required if not post.get(key)]
        if missing:
            raise SystemExit(f"{post.get('slug', '?')}: missing {', '.join(missing)}")
        if post["slug"] in seen:
            raise SystemExit(f"duplicate slug: {post['slug']}")
        seen.add(post["slug"])
        if post["category"] not in CATEGORIES:
            raise SystemExit(f"{post['slug']}: unknown category {post['category']}")
        count = word_count(post["body"])
        if not MIN_WORDS <= count <= MAX_WORDS:
            raise SystemExit(f"{post['slug']}: {count} words (expected {MIN_WORDS}-{MAX_WORDS})")
        length = len(post["description"])
        if not 140 <= length <= 160:
            raise SystemExit(f"{post['slug']}: description is {length} chars (expected 140-160)")
    post_slugs = {post["slug"] for post in posts}
    for post in posts:
        if not 2 <= len(post["related"]) <= 3:
            raise SystemExit(f"{post['slug']}: needs 2-3 related posts")
        for related in post["related"]:
            if related not in post_slugs or related == post["slug"]:
                raise SystemExit(f"{post['slug']}: bad related slug {related}")
    for page in pages:
        if page["slug"] in seen:
            raise SystemExit(f"duplicate page slug: {page['slug']}")
        seen.add(page["slug"])
    for category in CATEGORIES:
        if sum(1 for post in posts if post["category"] == category) < 1:
            raise SystemExit(f"empty category: {category}")


def main() -> None:
    posts_meta = json.loads(read(BLOG_CONTENT / "posts.json"))
    pages_meta = json.loads(read(CONTENT / "pages.json"))
    posts: list[dict] = []
    for meta in posts_meta:
        body_path = BLOG_CONTENT / f"{meta['slug']}.html"
        if not body_path.exists():
            raise SystemExit(f"missing article body: {body_path.relative_to(ROOT)}")
        post = dict(meta)
        post["body"] = read(body_path)
        post["body"], post["sections"] = add_heading_ids(post["body"])
        posts.append(post)
    pages: list[dict] = []
    for meta in pages_meta:
        body_path = CONTENT / "pages" / meta["body"]
        if not body_path.exists():
            raise SystemExit(f"missing page body: {body_path.relative_to(ROOT)}")
        page = dict(meta)
        page["body"] = read(body_path)
        page["body"], page["sections"] = add_heading_ids(page["body"])
        pages.append(page)
    validate(posts, pages)

    blog_dir = WEBSITE / "blog"
    category_dir = blog_dir / "category"
    category_dir.mkdir(parents=True, exist_ok=True)

    # Blog index
    cards = "".join(post_card(post, featured=(i == 0)) for i, post in enumerate(posts))
    category_cards = "".join(
        category_card(slug, sum(1 for post in posts if post["category"] == slug))
        for slug in CATEGORIES
    )
    index_body = fill(
        template("blog-index.html"),
        POST_COUNT=len(posts),
        CATEGORY_COUNT=len(CATEGORIES),
        CARDS=cards,
        CATEGORY_CARDS=category_cards,
    )
    index_schema = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "CollectionPage",
                "name": "Skyward Blog",
                "url": BASE + "/blog",
                "description": "Practical guides to ATC, live flight tracking and airport operations.",
                "hasPart": [
                    {"@type": "BlogPosting", "headline": post["title"], "url": f"{BASE}/blog/{post['slug']}"}
                    for post in posts
                ],
            },
            breadcrumb_schema([("Home", "/"), ("Blog", "/blog")]),
        ],
    }
    (blog_dir / "index.html").write_text(
        base_page(
            title="Skyward Blog — ATC, flight tracking and airport guides",
            description="Practical, plain-English guides to live ATC, ADS-B flight tracking, airport operations and the world behind the airport window.",
            canonical_path="/blog",
            body=index_body,
            schema=index_schema,
            body_class="blog-page blog-index-page",
        ),
        encoding="utf-8",
    )

    # Posts
    by_slug = {post["slug"]: post for post in posts}
    for post in posts:
        category = CATEGORIES[post["category"]]
        related = "".join(related_card(by_slug[slug]) for slug in post["related"])
        reading = max(1, round(word_count(post["body"]) / 220))
        body = fill(
            template("blog-post.html"),
            CATEGORY_SLUG=post["category"],
            CATEGORY_NAME=html.escape(category["name"]),
            TITLE=html.escape(post["title"]),
            DESCRIPTION=html.escape(post["description"]),
            DATE=post["date"],
            DATE_DISPLAY=display_date(post["date"]),
            READING_TIME=reading,
            TOC=toc_html(post["sections"]),
            BODY=post["body"],
            RELATED=related,
        )
        post_schema = {
            "@context": "https://schema.org",
            "@graph": [
                {
                    "@type": "BlogPosting",
                    "headline": post["title"],
                    "description": post["description"],
                    "datePublished": post["date"],
                    "dateModified": post["date"],
                    "author": {
                        "@type": "Organization",
                        "name": "Skyward Editorial",
                        "url": BASE + "/about#editorial",
                    },
                    "publisher": {
                        "@type": "Organization",
                        "name": "Skyward",
                        "logo": {"@type": "ImageObject", "url": OG_IMAGE},
                    },
                    "mainEntityOfPage": f"{BASE}/blog/{post['slug']}",
                    "image": OG_IMAGE,
                    "articleSection": category["name"],
                    "keywords": ", ".join(post["keywords"]),
                },
                breadcrumb_schema([
                    ("Home", "/"),
                    ("Blog", "/blog"),
                    (category["name"], f"/blog/category/{post['category']}"),
                    (post["title"], f"/blog/{post['slug']}"),
                ]),
            ],
        }
        extra = (
            f'<meta property="article:published_time" content="{post["date"]}" />\n'
            f'  <meta property="article:modified_time" content="{post["date"]}" />\n'
            f'  <meta property="article:section" content="{html.escape(category["name"])}" />'
        )
        html_doc = base_page(
            title=post["title"] + " — Skyward",
            description=post["description"],
            canonical_path=f"/blog/{post['slug']}",
            body=body,
            schema=post_schema,
            body_class="blog-page post-page",
            og_type="article",
            extra_head=extra,
        )
        (blog_dir / f"{post['slug']}.html").write_text(html_doc, encoding="utf-8")

    # Category hubs
    for slug, category in CATEGORIES.items():
        group = [post for post in posts if post["category"] == slug]
        cards = "".join(post_card(post) for post in group)
        body = fill(
            template("blog-category.html"),
            CATEGORY_NAME=html.escape(category["name"]),
            CATEGORY_DESCRIPTION=html.escape(category["description"]),
            POST_COUNT=len(group),
            CARDS=cards,
        )
        schema = {
            "@context": "https://schema.org",
            "@graph": [
                {
                    "@type": "CollectionPage",
                    "name": category["name"],
                    "url": f"{BASE}/blog/category/{slug}",
                    "description": category["description"],
                },
                breadcrumb_schema([("Home", "/"), ("Blog", "/blog"), (category["name"], f"/blog/category/{slug}")]),
            ],
        }
        (category_dir / f"{slug}.html").write_text(
            base_page(
                title=category["name"] + " — Skyward Blog",
                description=category["description"],
                canonical_path=f"/blog/category/{slug}",
                body=body,
                schema=schema,
                body_class="blog-page category-page",
            ),
            encoding="utf-8",
        )

    # Supporting pages
    for page in pages:
        body = fill(
            template("blog-page.html"),
            TITLE=html.escape(page["title"]),
            KICKER=html.escape(page.get("kicker", "Skyward")),
            DESCRIPTION=html.escape(page["description"]),
            BODY=page["body"],
        )
        graph: list[dict] = [
            {
                "@type": page.get("schema_type", "WebPage"),
                "name": page["title"],
                "url": f"{BASE}/{page['slug']}",
                "description": page["description"],
            },
            breadcrumb_schema([("Home", "/"), (page["title"], f"/{page['slug']}")]),
        ]
        if page["slug"] == "about":
            graph.append({
                "@type": "Organization",
                "name": "Skyward",
                "url": BASE,
                "logo": {"@type": "ImageObject", "url": OG_IMAGE},
                "description": "A local-first flight tracker and ATC workspace for macOS and Windows.",
            })
            graph.append({"@type": "WebSite", "name": "Skyward", "url": BASE})
        if page.get("faq"):
            graph.append({
                "@type": "FAQPage",
                "mainEntity": [
                    {
                        "@type": "Question",
                        "name": item["q"],
                        "acceptedAnswer": {"@type": "Answer", "text": item["a"]},
                    }
                    for item in page["faq"]
                ],
            })
        schema = {"@context": "https://schema.org", "@graph": graph}
        (WEBSITE / f"{page['slug']}.html").write_text(
            base_page(
                title=(page["title"] if "Skyward" in page["title"] else page["title"] + " — Skyward"),
                description=page["description"],
                canonical_path=f"/{page['slug']}",
                body=body,
                schema=schema,
                body_class="content-page-wrap",
            ),
            encoding="utf-8",
        )

    # Sitemap: canonical, indexable pages only.
    urls: list[tuple[str, str, str]] = [
        ("/", "1.0", posts[0]["date"]),
        ("/blog", "0.9", posts[0]["date"]),
    ]
    for slug in CATEGORIES:
        urls.append((f"/blog/category/{slug}", "0.7", posts[0]["date"]))
    for post in posts:
        urls.append((f"/blog/{post['slug']}", "0.8", post["date"]))
    for page in pages:
        urls.append((f"/{page['slug']}", "0.6", posts[0]["date"]))
    sitemap = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for path, priority, lastmod in urls:
        sitemap.append(
            f"  <url><loc>{BASE}{path}</loc><lastmod>{lastmod}</lastmod>"
            f"<changefreq>monthly</changefreq><priority>{priority}</priority></url>"
        )
    sitemap.append("</urlset>")
    (WEBSITE / "sitemap.xml").write_text("\n".join(sitemap) + "\n", encoding="utf-8")

    counts = {slug: sum(1 for post in posts if post["category"] == slug) for slug in CATEGORIES}
    print(f"Built {len(posts)} posts, {len(CATEGORIES)} category hubs and {len(pages)} supporting pages.")
    print("Category counts: " + ", ".join(f"{CATEGORIES[k]['name']}={v}" for k, v in counts.items()))
    print(f"Sitemap URLs: {len(urls)}")
    for post in posts:
        print(f"  {word_count(post['body']):4d} words  {post['slug']}")


if __name__ == "__main__":
    main()
