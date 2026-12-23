# Reference image server for Kepler, using Qwen-Image (Apache 2.0, open weights, strong text rendering).
# Run it on a machine with an NVIDIA GPU (about 24 GB of VRAM, or use CPU offload on less).
#
#   pip install fastapi uvicorn diffusers transformers accelerate torch
#   export IMAGE_SERVER_TOKEN=some-long-random-secret
#   uvicorn qwen-image-server:app --host 0.0.0.0 --port 8080
#
# Then expose it over HTTPS (for example with a Cloudflare Tunnel) and set in Vercel:
#   IMAGE_SERVER_URL=https://your-tunnel.example/generate
#   IMAGE_SERVER_TOKEN=the same secret
#
# Contract: POST /generate with JSON { "prompt", "width", "height" } returns JSON { "mimeType", "data" } (base64 PNG).
# Not run against a live GPU yet: check the model id and the first image before relying on it.
import base64
import io
import os

import torch
from diffusers import DiffusionPipeline
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

MODEL_ID = os.environ.get("QWEN_IMAGE_MODEL", "Qwen/Qwen-Image")
TOKEN = os.environ.get("IMAGE_SERVER_TOKEN", "")

app = FastAPI()
pipe = DiffusionPipeline.from_pretrained(MODEL_ID, torch_dtype=torch.bfloat16)
pipe.enable_model_cpu_offload()


class Req(BaseModel):
    prompt: str
    width: int = 1024
    height: int = 1024


@app.post("/generate")
def generate(req: Req, authorization: str = Header(default="")):
    if TOKEN and authorization != f"Bearer {TOKEN}":
        raise HTTPException(status_code=401, detail="bad token")
    prompt = req.prompt.strip()[:1000]
    if not prompt:
        raise HTTPException(status_code=400, detail="prompt is required")
    image = pipe(prompt=prompt, width=min(req.width, 1536), height=min(req.height, 1536),
                 num_inference_steps=30, true_cfg_scale=4.0).images[0]
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return {"mimeType": "image/png", "data": base64.b64encode(buf.getvalue()).decode()}
