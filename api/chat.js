export default async function handler(req, res) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");

    if (req.method === "OPTIONS") {
        return res.status(200).end();
    }

    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method not allowed. Gunakan POST." });
    }

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
        return res.status(500).json({ error: "GROQ_API_KEY belum diatur di Vercel Environment Variables." });
    }

    function trimToWordLimit(text, maxWords = 28) {
        let clean = String(text || "")
            .replace(/<think>[\s\S]*?<\/think>/gi, " ")
            .replace(/\s+/g, " ")
            .trim();

        if (!clean) return "";

        const words = clean.split(" ").filter(Boolean);
        if (words.length <= maxWords) {
            return clean;
        }

        // Potong rapi di akhir kalimat atau tanda baca terdekat jika memungkinkan
        const slice = words.slice(0, maxWords).join(" ");
        const lastPunct = Math.max(slice.lastIndexOf("."), slice.lastIndexOf("!"), slice.lastIndexOf("?"));
        if (lastPunct >= Math.floor(slice.length * 0.55)) {
            return slice.slice(0, lastPunct + 1).trim();
        }
        return slice;
    }

    try {
        const { systemPrompt, messages } = req.body || {};
        const safeMessages = Array.isArray(messages) ? messages.slice(-12) : [];

        const enhancedSystemPrompt = `${systemPrompt || ""}
PENTING:
- Jawab maksimal 25 kata dalam 1 kalimat utuh (jangan terpotong).
- Selalu nyambung dengan obrolan sebelumnya.
- Jika user tanya "yang 1 bulan" setelah bahas VPS Anti Mati atau Script Bot, sebutkan harga paket 1 bulan / 30 hari yang relevan.`.trim();

        const chatMessages = [
            { role: "system", content: enhancedSystemPrompt },
            ...safeMessages
        ];

        let dynamicModels = [];
        try {
            const modelsRes = await fetch("https://api.groq.com/openai/v1/models", {
                headers: { "Authorization": `Bearer ${apiKey}` }
            });
            if (modelsRes.ok) {
                const modelsJson = await modelsRes.json();
                const allIds = (modelsJson?.data || [])
                    .map((m) => m?.id)
                    .filter((id) =>
                        typeof id === "string" &&
                        !/whisper|guard|tts|embedding|moderation|vision/i.test(id)
                    );

                const preferred = allIds.filter((id) => /llama|gpt-oss|qwen|gemma/i.test(id));
                const others = allIds.filter((id) => !preferred.includes(id));
                dynamicModels = [...preferred, ...others];
            }
        } catch (_) {}

        const fallbackModels = [
            "llama-3.3-70b-versatile",
            "llama-3.1-8b-instant",
            "openai/gpt-oss-120b",
            "openai/gpt-oss-20b",
            "qwen/qwen3-32b"
        ];

        const candidateModels = [...new Set([...dynamicModels, ...fallbackModels])];

        let lastError = "Tidak ada model yang merespons";
        let lastStatus = 400;

        for (const model of candidateModels) {
            const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${apiKey}`
                },
                body: JSON.stringify({
                    model,
                    temperature: 0.65,
                    max_tokens: 220,
                    messages: chatMessages
                })
            });

            const rawGroq = await groqRes.text();
            let data = {};
            try {
                data = JSON.parse(rawGroq);
            } catch (_) {
                data = { raw: rawGroq };
            }

            if (groqRes.ok) {
                const msg = data?.choices?.[0]?.message || {};
                const rawContent = msg.content || msg.reasoning_content || msg.reasoning || "";
                const reply = trimToWordLimit(rawContent, 28);

                if (reply) {
                    return res.status(200).json({ reply, modelUsed: model });
                }
            }

            lastStatus = groqRes.status;
            lastError = data?.error?.message || data?.raw || `Groq HTTP ${groqRes.status}`;

            if (groqRes.status === 401 || groqRes.status === 429) {
                return res.status(groqRes.status).json({ error: `[${model}] ${lastError}` });
            }
        }

        return res.status(lastStatus).json({
            error: `Semua model gagal. Error terakhir: ${lastError}`
        });
    } catch (err) {
        return res.status(500).json({ error: `Server handler error: ${err.message}` });
    }
}
