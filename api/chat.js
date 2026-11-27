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

    try {
        const { systemPrompt, messages } = req.body || {};
        const chatMessages = [
            { role: "system", content: systemPrompt },
            ...(Array.isArray(messages) ? messages : [])
        ];

        // 1. Ambil daftar model aktif dari Groq
        let dynamicModels = [];
        try {
            const modelsRes = await fetch("https://api.groq.com/openai/v1/models", {
                headers: { "Authorization": `Bearer ${apiKey}` }
            });
            if (modelsRes.ok) {
                const modelsJson = await modelsRes.json();
                const allIds = (modelsJson?.data || [])
                    .map((m) => m?.id)
                    .filter((id) => typeof id === "string" && !id.includes("whisper") && !id.includes("guard") && !id.includes("tts"));

                // Prioritaskan model llama / gpt-oss / qwen jika ada
                const preferred = allIds.filter((id) =>
                    /llama|gpt-oss|qwen|gemma/i.test(id)
                );
                const others = allIds.filter((id) => !preferred.includes(id));
                dynamicModels = [...preferred, ...others];
            }
        } catch (_) {
            // Abaikan jika gagal mengambil daftar model, pakai fallback di bawah
        }

        const fallbackModels = [
            "llama-3.3-70b-versatile",
            "llama-3.1-8b-instant",
            "qwen/qwen3-32b",
            "openai/gpt-oss-120b",
            "openai/gpt-oss-20b"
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
                    temperature: 0.75,
                    max_tokens: 90,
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
                let reply = data?.choices?.[0]?.message?.content?.trim() || "Maaf kak, kabel otakku tersandung dikit, coba ulangi ya!";

                // Bersihkan tag <think> jika model reasoning mengeluarkannya
                reply = reply.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

                const words = reply.split(/\s+/).filter(Boolean);
                if (words.length > 30) {
                    reply = words.slice(0, 30).join(" ");
                }

                return res.status(200).json({ reply, modelUsed: model });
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
