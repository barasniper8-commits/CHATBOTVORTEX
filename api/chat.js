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

    function sanitizeReply(rawText, maxWords = 200) {
        let text = String(rawText || "");

        // Hapus blok <think>...</think> atau <thought>...</thought>
        text = text.replace(/<(think|thought|analysis|reasoning)>[\s\S]*?<\/\1>/gi, " ");

        // Potong jika model mulai mengarang lanjutan giliran percakapan ([USER], [ASSISTANT], User:, Assistant:)
        text = text.split(/\n?\s*(\[(?:USER|ASSISTANT|SYSTEM)\]|(?:User|Assistant)\s*:)/i)[0];

        // Buang baris meta-instruksi berbahasa Inggris jika sempat muncul
        const metaPatterns = [
            /^\s*(we need to|the user asks|the user is asking|let's respond|let us respond|respond with|style:|tone:|rule:|note:|reasoning:|analysis:)/i,
            /\b(meaning "what are|in indonesian, style humorous|1[–-]30 words|1[–-]200 words)\b/i
        ];

        const lines = text
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
            .filter((line) => !metaPatterns.some((rx) => rx.test(line)));

        text = lines.join(" ").replace(/\s+/g, " ").trim();
        if (!text) return "";

        const words = text.split(" ").filter(Boolean);
        if (words.length > maxWords) {
            const slice = words.slice(0, maxWords).join(" ");
            const lastPunct = Math.max(slice.lastIndexOf("."), slice.lastIndexOf("!"), slice.lastIndexOf("?"));
            if (lastPunct >= Math.floor(slice.length * 0.6)) {
                return slice.slice(0, lastPunct + 1).trim();
            }
            return slice;
        }

        return text;
    }

    try {
        const { systemPrompt, messages } = req.body || {};
        const safeMessages = Array.isArray(messages) ? messages.slice(-14) : [];

        const finalSystemPrompt = `${systemPrompt || ""}
PENTING:
- Balas langsung ke pengguna dalam bahasa Indonesia alami (1 sampai 200 kata).
- Panggil pengguna dengan "kak" atau "bre" secara luwes.
- DILARANG menulis "[USER]", "[ASSISTANT]", catatan berpikir, atau mengarang balasan pengguna.
- Selalu nyambung dengan konteks obrolan sebelumnya.`.trim();

        const chatMessages = [
            { role: "system", content: finalSystemPrompt },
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
                        !/whisper|guard|tts|embedding|moderation|vision|audio|playai/i.test(id)
                    );

                const chatFirst = allIds.filter((id) => /llama|gemma|mixtral/i.test(id));
                const others = allIds.filter((id) => !chatFirst.includes(id));
                dynamicModels = [...chatFirst, ...others];
            }
        } catch (_) {}

        const fallbackModels = [
            "llama-3.3-70b-versatile",
            "llama-3.1-8b-instant",
            "gemma2-9b-it",
            "openai/gpt-oss-120b",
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
                    temperature: 0.7,
                    max_tokens: 550,
                    messages: chatMessages,
                    stop: ["[USER]", "[ASSISTANT]", "User:", "Assistant:"]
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
                const candidateText = msg.content || msg.reasoning_content || "";
                const reply = sanitizeReply(candidateText, 200);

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
