
const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, "public");

// Middleware
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

// Homepage
app.get("/", (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

// Server status
app.get("/api/status", (req, res) => {
    res.json({
        online: true,
        website: "PSV Hub",
        version: "2.0.0",
        apiConfigured: Boolean(process.env.FOOTBALL_DATA_TOKEN)
    });
});

// Competitions API
app.get("/api/competitions", async (req, res) => {
    const token = process.env.FOOTBALL_DATA_TOKEN;

    if (!token) {
        return res.status(503).json({
            error: "Football API token ontbreekt."
        });
    }

    try {
        const response = await fetch(
            "https://api.football-data.org/v4/competitions",
            {
                headers: {
                    "X-Auth-Token": token
                }
            }
        );

        const data = await response.json();

        if (!response.ok) {
            return res.status(response.status).json({
                error: "Football API request mislukt."
            });
        }

        res.json(data);

    } catch (error) {
        console.error(error);

        res.status(500).json({
            error: "API verbinding mislukt."
        });
    }
});

// 404
app.use((req, res) => {
    res.status(404).send("Pagina niet gevonden - PSV Hub");
});

// Start server
app.listen(PORT, "0.0.0.0", () => {
    console.log("================================");
    console.log(" PSV HUB ONLINE");
    console.log(" Port:", PORT);
    console.log(" Public folder:", PUBLIC_DIR);
    console.log("================================");
});
