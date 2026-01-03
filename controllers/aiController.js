import sql from "../configs/db.js";
import { clerkClient } from "@clerk/express";
import axios from "axios";
import { v2 as cloudinary } from "cloudinary";
import fs from "fs";
import pdf from "pdf-parse/lib/pdf-parse.js";
import FormData from "form-data";

/* ===============================
   GEMINI CLIENT (PRO MODEL)
================================ */
const gemini = axios.create({
  baseURL: "https://generativelanguage.googleapis.com/v1beta/models",
  params: { key: process.env.GEMINI_API_KEY },
  headers: { "Content-Type": "application/json" }
});




/* ===============================
   BASIC RATE LIMIT
================================ */
let lastCall = 0;
const rateGuard = () => {
  if (Date.now() - lastCall < 2000) return false;
  lastCall = Date.now();
  return true;
};

/* ===============================
   SAFE TEXT EXTRACTOR
================================ */
const getGeminiText = (res) =>
  res?.data?.candidates?.[0]?.content?.parts?.[0]?.text ??
  "No response generated.";

/* ===============================
   GENERATE ARTICLE
================================ */
export const generateArticle = async (req, res) => {
  try {
    if (!rateGuard()) {
      return res.status(429).json({ success: false, message: "Too many requests" });
    }

    if (!req.auth) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { userId } = req.auth();
    const { prompt } = req.body;
    const plan = req.plan ?? "free";
    const free_usage = req.free_usage ?? 0;

    if (!prompt || !prompt.trim()) {
      return res.status(400).json({ success: false, message: "Prompt is required" });
    }

    if (plan !== "premium" && free_usage >= 10) {
      return res.json({ success: false, message: "Limit reached. Upgrade to continue." });
    }

    const response = await gemini.post(
  "/gemini-2.5-flash:generateContent",
  {
    contents: [
      {
        parts: [{ text: prompt }]
      }
    ]
  }
);

const content =
  response.data.candidates[0].content.parts[0].text;


    await sql`
      INSERT INTO creations (user_id, prompt, content, type)
      VALUES (${userId}, ${prompt}, ${content}, 'article')
    `;

    if (plan !== "premium") {
      await clerkClient.users.updateUserMetadata(userId, {
        privateMetadata: { free_usage: free_usage + 1 },
      });
    }

    res.json({ success: true, content });
  } catch (err) {
    console.error("Article error:", err.response?.data || err.message);
    res.status(500).json({ success: false, message: "Article generation failed" });
  }
};

/* ===============================
   GENERATE BLOG TITLE
================================ */
export const generateBlogTitle = async (req, res) => {
  try {
    if (!rateGuard()) {
      return res.status(429).json({ success: false, message: "Too many requests" });
    }

    if (!req.auth) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { userId } = req.auth();
    const { prompt } = req.body;
    const plan = req.plan ?? "free";
    const free_usage = req.free_usage ?? 0;

    if (!prompt || !prompt.trim()) {
      return res.status(400).json({ success: false, message: "Prompt is required" });
    }

    if (plan !== "premium" && free_usage >= 10) {
      return res.json({ success: false, message: "Limit reached. Upgrade to continue." });
    }

    const response = await gemini.post(
      "/gemini-2.5-flash:generateContent",
      { contents: [{ parts: [{ text: prompt }] }] }
    );

    const content = getGeminiText(response);

    await sql`
      INSERT INTO creations (user_id, prompt, content, type)
      VALUES (${userId}, ${prompt}, ${content}, 'blog-title')
    `;

    if (plan !== "premium") {
      await clerkClient.users.updateUserMetadata(userId, {
        privateMetadata: { free_usage: free_usage + 1 },
      });
    }

    res.json({ success: true, content });
  } catch (err) {
    console.error("Blog title error:", err.response?.data || err.message);
    res.status(500).json({ success: false, message: "Blog title generation failed" });
  }
};

/* ===============================
   GENERATE IMAGE (CLIPDROP)
================================ */
export const generateImage = async (req, res) => {
  try {
    if (!req.auth) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { userId } = req.auth();
    const { prompt, publish } = req.body;
    const plan = req.plan ?? "free";

    if (plan !== "premium") {
      return res.json({ success: false, message: "Premium only feature" });
    }

    const formData = new FormData();
    formData.append("prompt", prompt);

    const { data } = await axios.post(
      "https://clipdrop-api.co/text-to-image/v1",
      formData,
      {
        headers: {
          ...formData.getHeaders(),
          "x-api-key": process.env.CLIPDROP_API_KEY,
        },
        responseType: "arraybuffer",
      }
    );

    const base64 = `data:image/png;base64,${Buffer.from(data).toString("base64")}`;
    const { secure_url } = await cloudinary.uploader.upload(base64);

    await sql`
      INSERT INTO creations (user_id, prompt, content, type, publish)
      VALUES (${userId}, ${prompt}, ${secure_url}, 'image', ${publish ?? false})
    `;

    res.json({ success: true, content: secure_url });
  } catch (err) {
    console.error("Image error:", err.response?.data || err.message);
    res.status(500).json({ success: false, message: "Image generation failed" });
  }
};

/* ===============================
   REMOVE BACKGROUND
================================ */
export const removeImageBackground = async (req, res) => {
  try {
    if (!req.auth) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { userId } = req.auth();
    const plan = req.plan ?? "free";
    const image = req.file;

    if (plan !== "premium") {
      return res.json({ success: false, message: "Premium only feature" });
    }

    const { secure_url } = await cloudinary.uploader.upload(image.path, {
      transformation: [{ effect: "background_removal" }],
    });

    await sql`
      INSERT INTO creations (user_id, prompt, content, type)
      VALUES (${userId}, 'Remove background', ${secure_url}, 'image')
    `;

    res.json({ success: true, content: secure_url });
  } catch (err) {
    console.error("Background removal error:", err.message);
    res.status(500).json({ success: false, message: "Background removal failed" });
  }
};

/* ===============================
   REMOVE OBJECT
================================ */
export const removeImageObject = async (req, res) => {
  try {
    if (!req.auth) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { userId } = req.auth();
    const { object } = req.body;
    const plan = req.plan ?? "free";
    const image = req.file;

    if (plan !== "premium") {
      return res.json({ success: false, message: "Premium only feature" });
    }

    const { public_id } = await cloudinary.uploader.upload(image.path);

    const imageUrl = cloudinary.url(public_id, {
      transformation: [{ effect: `gen_remove:${object}` }],
    });

    await sql`
      INSERT INTO creations (user_id, prompt, content, type)
      VALUES (${userId}, ${`Removed ${object}`}, ${imageUrl}, 'image')
    `;

    res.json({ success: true, content: imageUrl });
  } catch (err) {
    console.error("Object removal error:", err.message);
    res.status(500).json({ success: false, message: "Object removal failed" });
  }
};

/* ===============================
   RESUME REVIEW
================================ */
export const resumeReview = async (req, res) => {
  try {
    if (!rateGuard()) {
      return res.status(429).json({ success: false, message: "Too many requests" });
    }

    if (!req.auth) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const { userId } = req.auth();
    const plan = req.plan ?? "free";
    const resume = req.file;

    if (plan !== "premium") {
      return res.json({ success: false, message: "Premium only feature" });
    }

    const buffer = fs.readFileSync(resume.path);
    const pdfData = await pdf(buffer);

    const prompt = `Review this resume:\n\n${pdfData.text}`;

    const response = await gemini.post(
  "/gemini-2.5-flash:generateContent",
  {
    contents: [{ parts: [{ text: prompt }] }]
  }
);
const content = getGeminiText(response);

    await sql`
      INSERT INTO creations (user_id, prompt, content, type)
      VALUES (${userId}, 'Resume review', ${content}, 'resume-review')
    `;

    res.json({ success: true, content });
  } catch (err) {
    console.error("Resume review error:", err.response?.data || err.message);
    res.status(500).json({ success: false, message: "Resume review failed" });
  }
};
