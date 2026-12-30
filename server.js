
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const TOKEN = process.env.FOOTBALL_DATA_TOKEN;
const PSV_ID = 674;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ========================================
// HOMEPAGE
// ========================================

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ========================================
// FOOTBALL-DATA API
// ========================================

async function footballAPI(endpoint) {
    if (!TOKEN) {
        const error = new Error("FOOTBALL_DATA_TOKEN ontbreekt in Render.");
        error.status = 503;
        throw error;
    }

    const response = await fetch(
        `https://api.football-data.org/v4${endpoint}`,
        {
            headers: {
                "X-Auth-Token": TOKEN
            },
            signal: AbortSignal.timeout(15000)
        }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        const error = new Error(
            data.message || `Football API fout: ${response.status}`
        );
        error.status = response.status;
        throw error;
    }

    return data;
}

function handleError(res, error) {
    console.error("PSV Hub API:", error.message);

    res.status(error.status || 500).json({
        error: error.message || "Onbekende serverfout."
    });
}

// ========================================
// STATUS
// ========================================

app.get("/api/status", (req, res) => {
    res.json({
        online: true,
        website: "PSV Hub",
        version: "4.0.0",
        apiConfigured: Boolean(TOKEN),
        newsEnabled: true
    });
});

// ========================================
// COMPETITIONS
// ========================================

app.get("/api/competitions", async (req, res) => {
    try {
        const data = await footballAPI("/competitions");
        res.json(data);
    } catch (error) {
        handleError(res, error);
    }
});

// ========================================
// STANDINGS
// ========================================

app.get("/api/standings", async (req, res) => {
    const competition = req.query.competition || "DED";

    if (!["DED", "CL"].includes(competition)) {
        return res.status(400).json({
            error: "Onbekende competitie."
        });
    }

    try {
        const data = await footballAPI(
            `/competitions/${competition}/standings`
        );

        res.json({
            standings: data.standings || [],
            fetchedAt: new Date().toISOString(),
            stale: false
        });
    } catch (error) {
        handleError(res, error);
    }
});

// ========================================
// PSV MATCHES
// ========================================

app.get("/api/matches", async (req, res) => {
    try {
        const today = new Date();

        const from = new Date(today);
        from.setDate(from.getDate() - 30);

        const to = new Date(today);
        to.setDate(to.getDate() + 90);

        const dateFrom = from.toISOString().slice(0, 10);
        const dateTo = to.toISOString().slice(0, 10);

        const data = await footballAPI(
            `/teams/${PSV_ID}/matches?dateFrom=${dateFrom}&dateTo=${dateTo}`
        );

        res.json({
            matches: data.matches || [],
            fetchedAt: new Date().toISOString()
        });
    } catch (error) {
        handleError(res, error);
    }
});

// ========================================
// PSV TOP SCORERS
// ========================================

app.get("/api/scorers", async (req, res) => {
    try {
        const data = await footballAPI(
            "/competitions/DED/scorers?limit=100"
        );

        const scorers = (data.scorers || [])
            .filter(player => player.team?.id === PSV_ID)
            .map(player => ({
                name: player.player?.name || "Onbekend",
                goals: player.goals || 0,
                assists: player.assists || 0
            }))
            .sort((a, b) => b.goals - a.goals);

        res.json({ scorers });
    } catch (error) {
        handleError(res, error);
    }
});

// ========================================
// NEWS HELPERS
// ========================================

function decodeXML(value = "") {
    return value
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<[^>]*>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#(\d+);/g, (_, n) =>
            String.fromCodePoint(Number(n))
        )
        .replace(/&nbsp;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function rssTag(xml, tag) {
    const safe = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const match = xml.match(
        new RegExp(
            `<${safe}(?:\\s[^>]*)?>([\\s\\S]*?)</${safe}>`,
            "i"
        )
    );

    return match ? decodeXML(match[1]) : "";
}

function parseRSS(xml, source, psvFeed = false) {
    const entries = [
        ...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)
    ];

    return entries.map((entry) => {
        const item = entry[1];

        const title = rssTag(item, "title");
        const description =
            rssTag(item, "description") ||
            rssTag(item, "content:encoded");

        const link =
            rssTag(item, "link") ||
            rssTag(item, "guid");

        const date =
            rssTag(item, "pubDate") ||
            rssTag(item, "dc:date");

        const imageMatch =
            item.match(/<enclosure[^>]+url=["']([^"']+)["']/i) ||
            item.match(/<media:content[^>]+url=["']([^"']+)["']/i) ||
            item.match(/<media:thumbnail[^>]+url=["']([^"']+)["']/i);

        const image = imageMatch ? imageMatch[1] : "";

        const psv =
            psvFeed ||
            /\bPSV\b|Eindhovenaren|Philips Stadion/i.test(
                title + " " + description
            );

        return {
            title,
            desc: description.slice(0, 350),
            link,
            date,
            image,
            source,
            psv
        };
    }).filter(item =>
        item.title &&
        item.link.startsWith("http")
    );
}

// ========================================
// NEWS CACHE
// ========================================

let newsCache = [];
let newsCacheTime = 0;

const NEWS_FEEDS = [
    {
        url: "https://feeds.nos.nl/nosvoetbal",
        source: "NOS"
    },
    {
        url: "https://www.vi.nl/feed/news.xml",
        source: "VI"
    },
    {
        url: "https://www.voetbalprimeur.nl/feed/news.xml?tagPath=%2Fclubs%2Fpsv",
        source: "VoetbalPrimeur",
        psv: true
    }
];

async function fetchNewsFeed(feed) {
    try {
        const response = await fetch(feed.url, {
            headers: {
                "User-Agent": "PSV-Hub/4.0"
            },
            signal: AbortSignal.timeout(12000)
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        const xml = await response.text();

        return parseRSS(xml, feed.source, feed.psv);

    } catch (error) {
        console.error(
            `Nieuwsbron ${feed.source}:`,
            error.message
        );

        return [];
    }
}

async function refreshNews() {
    const results = await Promise.all(
        NEWS_FEEDS.map(fetchNewsFeed)
    );

    newsCache = results
        .flat()
        .filter(item => item.psv)
        .sort((a, b) => {
            const dateA = new Date(a.date).getTime() || 0;
            const dateB = new Date(b.date).getTime() || 0;

            return dateB - dateA;
        })
        .filter((item, index, array) =>
            array.findIndex(other =>
                other.link === item.link
            ) === index
        );

    newsCacheTime = Date.now();

    return newsCache;
}

// ========================================
// NEWS API
// ========================================

app.get("/api/news", async (req, res) => {
    try {
        if (
            newsCacheTime === 0 ||
            Date.now() - newsCacheTime > 5 * 60 * 1000
        ) {
            await refreshNews();
        }

        const source = req.query.source;

        let items = newsCache;

        if (source && source !== "Alles") {
            items = items.filter(item =>
                item.source.toLowerCase() === source.toLowerCase()
            );
        }

        res.json({
            items,
            total: items.length,
            fetchedAt: new Date(newsCacheTime).toISOString()
        });

    } catch (error) {
        console.error("Nieuws API:", error);

        res.status(500).json({
            error: "Nieuws ophalen mislukt.",
            items: []
        });
    }
});

// ========================================
// UNKNOWN API ROUTES
// ========================================

app.use("/api", (req, res) => {
    res.status(404).json({
        error: "Deze PSV Hub API-route bestaat niet."
    });
});

// ========================================
// UNKNOWN PAGES
// ========================================

app.use((req, res) => {
    res.status(404).send("Pagina niet gevonden - PSV Hub");
});

// ========================================
// START SERVER
// ========================================

app.listen(PORT, "0.0.0.0", () => {
    console.log("================================");
    console.log("       PSV HUB ONLINE");
    console.log("================================");
    console.log("Version:", "4.0.0");
    console.log("Port:", PORT);
    console.log("API configured:", Boolean(TOKEN));
    console.log("News sources:", NEWS_FEEDS.length);
    console.log("================================");
});
