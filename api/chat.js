export default async function handler(req, res) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
        return res.status(200).end();
    }

    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method not allowed" });
    }

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
        return res.status(500).json({ error: "GROQ_API_KEY belum diatur di Vercel" });
    }

    try {
        const { systemPrompt, messages } = req.body || {};

        const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: "llama-3.3-70b-versatile",
                temperature: 0.75,
                max_tokens: 90,
                messages: [
                    { role: "system", content: systemPrompt },
                    ...(Array.isArray(messages) ? messages : [])
                ]
            })
        });

        const data = await groqRes.json();
        let reply = data?.choices?.[0]?.message?.content?.trim() || "Maaf kak, kabel otakku tersandung dikit, ulangi ya!";

        // Batasi maksimal 30 kata agar selalu ringkas
        const words = reply.split(/\s+/).filter(Boolean);
        if (words.length > 30) {
            reply = words.slice(0, 30).join(" ");
        }

        return res.status(200).json({ reply });
    } catch (err) {
        return res.status(500).json({ error: err.message || "Gagal menghubungi AI" });
    }
}
