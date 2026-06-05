const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const multer = require("multer");
const COS = require("cos-nodejs-sdk-v5");

const app = express();
const port = process.env.PORT || 80;

const Z_IMAGE_ENDPOINT = process.env.MODELSCOPE_API_BASE || "https://api-inference.modelscope.cn/v1/images/generations";
const Z_IMAGE_MODEL = process.env.Z_IMAGE_MODEL || "Tongyi-MAI/Z-Image-Turbo";
const Z_IMAGE_TIMEOUT_MS = Number(process.env.Z_IMAGE_TIMEOUT_MS || 45000);
const Z_IMAGE_POLL_INTERVAL_MS = Number(process.env.Z_IMAGE_POLL_INTERVAL_MS || 2500);
const Z_IMAGE_MAX_POLLS = Number(process.env.Z_IMAGE_MAX_POLLS || 18);
const Z_IMAGE_RETRIES = Number(process.env.Z_IMAGE_RETRIES || 2);
const COS_MAX_SIZE_MB = Number(process.env.COS_MAX_SIZE_MB || 8);
const COS_UPLOAD_DIR = process.env.COS_UPLOAD_DIR || "momo-archive/uploads";

const posterStyle = [
  "Japanese healing atmosphere",
  "warm cinematic lighting",
  "editorial composition",
  "storybook feeling",
  "soft shadows",
  "35mm film tone",
  "minimal typography",
  "premium emotional design",
  "gentle composition",
  "high-end archive aesthetic",
  "quiet emotional mood",
  "warm beige tones",
  "subtle grain texture"
].join(", ");

const allowedImageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
const extensionByMime = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp"
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 1,
    fileSize: COS_MAX_SIZE_MB * 1024 * 1024
  }
});

app.use(cors());
app.use(morgan("tiny"));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requiredEnv(name) {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing ${name}`);
  }

  return value;
}

function buildImagePrompt(data) {
  return `
Create a premium cinematic pet archive poster.

Pet personality:
${data.personality}

Hidden identity:
${data.identity}

Mood:
${data.mood}

Pet quote:
${data.quote}

Visual style:
${posterStyle}

cinematic atmosphere,
Japanese healing,
editorial poster design,
warm minimal magazine layout,
quiet negative space for typography,

Keep the pet appearance accurate.

Do not cartoonize.

Do not add extra animals.

Do not use cyberpunk, neon sci-fi, exaggerated effects, or low-quality AI aesthetics.

Do not place unreadable random text in the image.

Warm emotional atmosphere.

Japanese healing cinematic feeling.
`;
}

function validatePosterBody(body) {
  const personality = String(body.personality || "").trim();
  const identity = String(body.identity || "").trim();
  const mood = String(body.mood || "").trim();
  const quote = String(body.quote || "").trim();
  const petImageUrl = String(body.pet_image_url || "").trim();

  if (!personality || !identity || !mood || !quote) {
    throw new Error("Missing required poster fields");
  }

  return {
    pet_image_url: petImageUrl,
    personality,
    identity,
    mood,
    quote
  };
}

function pickImageUrl(payload) {
  return (
    payload?.output_images?.[0] ||
    payload?.output?.url ||
    payload?.output?.image_url ||
    payload?.output?.images?.[0]?.url ||
    payload?.images?.[0]?.url ||
    payload?.data?.[0]?.url ||
    payload?.url ||
    payload?.image_url ||
    ""
  );
}

function pickTaskId(payload) {
  return payload?.task_id || payload?.id || payload?.data?.task_id || "";
}

function buildTaskUrl(endpoint, taskId) {
  return `${endpoint.replace(/\/v1\/images\/generations\/?$/, "")}/v1/tasks/${taskId}`;
}

async function fetchJson(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    const text = await response.text();
    let body = {};

    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }

    return {
      ok: response.ok,
      status: response.status,
      body
    };
  } finally {
    clearTimeout(timer);
  }
}

async function pollPosterTask(taskId, apiKey) {
  const taskUrl = buildTaskUrl(Z_IMAGE_ENDPOINT, taskId);

  for (let count = 0; count < Z_IMAGE_MAX_POLLS; count += 1) {
    await sleep(Z_IMAGE_POLL_INTERVAL_MS);

    const result = await fetchJson(taskUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-ModelScope-Task-Type": "image_generation"
      }
    }, Z_IMAGE_TIMEOUT_MS);

    if (!result.ok) {
      throw new Error(result.body?.message || result.body?.error || `ModelScope task failed: ${result.status}`);
    }

    const status = result.body?.task_status || result.body?.status;
    const imageUrl = pickImageUrl(result.body);

    if (imageUrl) {
      return imageUrl;
    }

    if (status === "FAILED" || status === "FAILURE" || status === "CANCELED") {
      throw new Error(result.body?.message || "ModelScope poster task failed");
    }
  }

  throw new Error("ModelScope poster generation timed out");
}

async function requestPosterOnce(body, apiKey) {
  const prompt = buildImagePrompt(body);
  const payload = {
    model: Z_IMAGE_MODEL,
    prompt,
    size: "1024x1536",
    n: 1
  };

  if (/^https?:\/\//.test(body.pet_image_url)) {
    payload.image_url = body.pet_image_url;
  }

  const result = await fetchJson(Z_IMAGE_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "X-ModelScope-Async-Mode": "true"
    },
    body: JSON.stringify(payload)
  }, Z_IMAGE_TIMEOUT_MS);

  if (!result.ok) {
    throw new Error(result.body?.message || result.body?.error || `ModelScope request failed: ${result.status}`);
  }

  const imageUrl = pickImageUrl(result.body);
  const taskId = pickTaskId(result.body);

  if (imageUrl) {
    return imageUrl;
  }

  if (taskId) {
    return pollPosterTask(taskId, apiKey);
  }

  throw new Error("ModelScope returned an empty image result");
}

async function generatePoster(body) {
  const apiKey = process.env.API_KEY || process.env.MODELSCOPE_API_KEY;

  if (!apiKey) {
    throw new Error("Missing API_KEY");
  }

  const validBody = validatePosterBody(body);
  let lastError = null;

  for (let attempt = 0; attempt <= Z_IMAGE_RETRIES; attempt += 1) {
    try {
      return {
        image_url: await requestPosterOnce(validBody, apiKey)
      };
    } catch (error) {
      lastError = error;

      if (attempt < Z_IMAGE_RETRIES) {
        await sleep(800 * (attempt + 1));
      }
    }
  }

  throw lastError || new Error("Poster generation failed");
}

function createCosClient() {
  return new COS({
    SecretId: requiredEnv("COS_SECRET_ID"),
    SecretKey: requiredEnv("COS_SECRET_KEY")
  });
}

function buildCosKey(file) {
  const date = new Date().toISOString().slice(0, 10);
  const extension = extensionByMime[file.mimetype] || ".jpg";
  const id = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex");

  return `${COS_UPLOAD_DIR.replace(/\/$/, "")}/${date}/${id}${extension}`;
}

function buildCosUrl(key) {
  const bucket = requiredEnv("COS_BUCKET");
  const region = requiredEnv("COS_REGION");
  const encodedKey = key.split("/").map((part) => encodeURIComponent(part)).join("/");
  const publicDomain = process.env.COS_PUBLIC_DOMAIN || "";

  if (publicDomain) {
    return `${publicDomain.replace(/\/$/, "")}/${encodedKey}`;
  }

  return `https://${bucket}.cos.${region}.myqcloud.com/${encodedKey}`;
}

function putCosObject(file) {
  if (!file) {
    throw new Error("Missing image file");
  }

  if (!allowedImageTypes.has(file.mimetype)) {
    throw new Error("Unsupported image format. Please upload JPG, PNG, or WEBP.");
  }

  const bucket = requiredEnv("COS_BUCKET");
  const region = requiredEnv("COS_REGION");
  const key = buildCosKey(file);
  const cos = createCosClient();

  return new Promise((resolve, reject) => {
    cos.putObject({
      Bucket: bucket,
      Region: region,
      Key: key,
      Body: file.buffer,
      ContentType: file.mimetype
    }, (error) => {
      if (error) {
        reject(error);
        return;
      }

      resolve({
        image_url: buildCosUrl(key),
        key
      });
    });
  });
}

app.get("/", (req, res) => {
  res.json({
    name: "MOMO Archive API",
    ok: true
  });
});

app.get("/health", (req, res) => {
  res.json({
    ok: true
  });
});

app.post("/api/uploadImage", upload.single("file"), async (req, res) => {
  try {
    const result = await putCosObject(req.file);

    res.json({
      image_url: result.image_url
    });
  } catch (error) {
    res.status(500).json({
      error: error.message || "Image upload failed"
    });
  }
});

app.post("/api/generatePoster", async (req, res) => {
  try {
    const result = await generatePoster(req.body || {});

    res.json({
      image_url: result.image_url
    });
  } catch (error) {
    res.status(500).json({
      error: error.message || "Poster generation failed"
    });
  }
});

app.listen(port, () => {
  console.log(`MOMO Archive API started on port ${port}`);
});
