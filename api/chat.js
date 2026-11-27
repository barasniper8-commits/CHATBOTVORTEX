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

    function sanitizeReply(rawText, profileName, maxWords = 200) {
        let text = String(rawText || "");

        // Hapus blok tag reasoning / think
        text = text.replace(/<(think|thought|analysis|reasoning)>[\s\S]*?<\/\1>/gi, " ");

        // Potong jika model mulai mensimulasikan giliran [USER] atau [ASSISTANT]
        text = text.split(/\n?\s*\[(USER|ASSISTANT|SYSTEM|HUMAN|AI)\]/i)[0];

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

        // Pastikan tidak berakhiran frasa "tunjukkan kebutuhan Anda..." yang kaku
        if (/tunjukkan kebutuhan anda/i.test(text) && profileName) {
            text = text.replace(/tunjukkan kebutuhan anda[^.!?]*[.!?]?/gi, "").trim();
        }

        return text;
    }

    try {
        const { systemPrompt, messages, userName } = req.body || {};
        const cleanUserName = String(userName || "").trim();
        const safeMessages = Array.isArray(messages) ? messages.slice(-14) : [];

        const identityLine = cleanUserName
            ? `Nama profil pengguna yang sedang chat adalah "${cleanUserName}". Panggil pengguna dengan nama "${cleanUserName}" (boleh dipadukan luwes dengan kak/abang/bro/mas jika cocok).`
            : `Panggil pengguna dengan luwes menggunakan "kak", "abang", "bro", atau "mas".`;

        const finalSystemPrompt = `${systemPrompt || ""}
ATURAN KETAT:
- ${identityLine}
- Panjang jawaban 1 sampai 200 kata, bahasa Indonesia alami, ramah, sopan, dan lucu ringan.
- DILARANG menulis catatan berpikir, instruksi, atau melanjutkan teks seolah-olah mengetikkan balasan "[USER]".
- Selalu nyambung dengan pertanyaan dan riwayat obrolan sebelumnya.`.trim();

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
                    stop: ["[USER]", "[user]", "User:", "[ASSISTANT]"],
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
                const candidateText = msg.content || msg.reasoning_content || "";
                const reply = sanitizeReply(candidateText, cleanUserName, 200);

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
