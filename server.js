
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.FOOTBALL_DATA_TOKEN;
const PSV_ID = 674;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Football-data.org API helper
async function footballAPI(endpoint) {
    if (!TOKEN) {
        throw new Error("FOOTBALL_DATA_TOKEN ontbreekt in Render.");
    }

    const response = await fetch(
        `https://api.football-data.org/v4${endpoint}`,
        {
            headers: {
                "X-Auth-Token": TOKEN
            }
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

// Common error handler
function handleError(res, error) {
    console.error("PSV Hub API:", error.message);

    res.status(error.status || 500).json({
        error: error.message || "Onbekende serverfout."
    });
}

// Server status
app.get("/api/status", (req, res) => {
    res.json({
        online: true,
        website: "PSV Hub",
        version: "3.0.0",
        apiConfigured: Boolean(TOKEN)
    });
});

// League standings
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

// PSV matches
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

// PSV top scorers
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

// News: no news provider configured yet.
// Return an empty list rather than a 404 or invented news.
app.get("/api/news", (req, res) => {
    res.json({
        items: [],
        message: "Nieuwsbron nog niet gekoppeld."
    });
});

// Unknown API routes
app.use("/api", (req, res) => {
    res.status(404).json({
        error: "Deze PSV Hub API-route bestaat niet."
    });
});

// Unknown website pages
app.use((req, res) => {
    res.status(404).send("Pagina niet gevonden - PSV Hub");
});

// Start server
app.listen(PORT, "0.0.0.0", () => {
    console.log("================================");
    console.log(" PSV HUB ONLINE");
    console.log(" Version: 3.0.0");
    console.log(" Port:", PORT);
    console.log(" API configured:", Boolean(TOKEN));
    console.log("================================");
});
