import React, { useEffect, useMemo, useRef, useState } from "https://esm.sh/react@18.2.0";
import { createRoot } from "https://esm.sh/react-dom@18.2.0/client";
import htm from "https://esm.sh/htm@3.1.1";
import { jsPDF } from "https://esm.sh/jspdf@2.5.1";
import * as pdfjsLib from "https://esm.sh/pdfjs-dist@4.10.38";
import { removeBackground as removeImageBackground } from "https://esm.sh/@imgly/background-removal@1.6.0";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

const html = htm.bind(React.createElement);

const COLORS = [
  { name: "Transparent", value: "transparent" },
  { name: "White", value: "#ffffff" },
  { name: "Red", value: "#e63946" },
  { name: "Blue", value: "#2563eb" },
  { name: "Green", value: "#16a34a" },
  { name: "Yellow", value: "#facc15" },
  { name: "Black", value: "#111827" },
];

const fileName = (name, suffix, ext) => {
  const base = name.replace(/\.[^/.]+$/, "") || "image";
  return `${base}-${suffix}.${ext}`;
};

const downloadBlob = (blob, name) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
};

const canvasToBlob = (canvas, type, quality = 0.95) =>
  new Promise((resolve) => canvas.toBlob(resolve, type, quality));

const blobToDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

const loadImage = (file) =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = URL.createObjectURL(file);
  });

const loadImageUrl = (url) =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = url;
  });

const createFlatCanvas = (sourceCanvas, scale = 1) => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(sourceCanvas.width * scale));
  canvas.height = Math.max(1, Math.round(sourceCanvas.height * scale));
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(sourceCanvas, 0, 0, canvas.width, canvas.height);
  return canvas;
};

const createSizedJpeg = async (sourceCanvas, targetBytes) => {
  if (!targetBytes) {
    const canvas = createFlatCanvas(sourceCanvas);
    return { blob: await canvasToBlob(canvas, "image/jpeg", 0.95), canvas };
  }

  let best = null;
  for (let scale = 1; scale >= 0.32; scale -= 0.08) {
    const canvas = createFlatCanvas(sourceCanvas, scale);
    let low = 0.35;
    let high = 0.95;

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const quality = (low + high) / 2;
      const blob = await canvasToBlob(canvas, "image/jpeg", quality);
      best = !best || blob.size < best.blob.size ? { blob, canvas } : best;

      if (blob.size <= targetBytes) {
        best = { blob, canvas };
        low = quality;
      } else {
        high = quality;
      }
    }

    if (best?.blob.size <= targetBytes) return best;
  }

  return best;
};

const createSizedPng = async (sourceCanvas, targetBytes) => {
  let best = null;
  for (let scale = 1; scale >= 0.28; scale -= targetBytes ? 0.08 : 1) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sourceCanvas.width * scale));
    canvas.height = Math.max(1, Math.round(sourceCanvas.height * scale));
    canvas.getContext("2d").drawImage(sourceCanvas, 0, 0, canvas.width, canvas.height);
    const blob = await canvasToBlob(canvas, "image/png");
    best = !best || blob.size < best.blob.size ? { blob, canvas } : best;
    if (!targetBytes || blob.size <= targetBytes) return { blob, canvas };
  }

  return best;
};

function App() {
  const canvasRef = useRef(null);
  const [sourceFile, setSourceFile] = useState(null);
  const [image, setImage] = useState(null);
  const [aiImage, setAiImage] = useState(null);
  const [aiImageUrl, setAiImageUrl] = useState("");
  const [processing, setProcessing] = useState(false);
  const [removeBackground, setRemoveBackground] = useState(true);
  const [background, setBackground] = useState("transparent");
  const [customColor, setCustomColor] = useState("#7c3aed");
  const [targetSize, setTargetSize] = useState(500);
  const [targetUnit, setTargetUnit] = useState("KB");
  const [status, setStatus] = useState("Upload an image to begin.");
  const [pdfStatus, setPdfStatus] = useState("Choose a PDF to turn pages into JPEG images.");

  const outputSize = useMemo(() => {
    const activeImage = removeBackground && aiImage ? aiImage : image;
    if (!activeImage) return { width: 0, height: 0 };
    return {
      width: activeImage.naturalWidth,
      height: activeImage.naturalHeight,
    };
  }, [aiImage, image, removeBackground]);

  useEffect(() => {
    if (!image || !canvasRef.current) return;
    renderImage();
  }, [aiImage, image, removeBackground, background, customColor]);

  useEffect(() => {
    return () => {
      if (aiImageUrl) URL.revokeObjectURL(aiImageUrl);
    };
  }, [aiImageUrl]);

  const onImageUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setStatus("Please choose a JPEG, PNG, or WebP image.");
      return;
    }

    try {
      const loaded = await loadImage(file);
      setSourceFile(file);
      setImage(loaded);
      setAiImage(null);
      setAiImageUrl((previousUrl) => {
        if (previousUrl) URL.revokeObjectURL(previousUrl);
        return "";
      });
      setStatus("Image loaded. Starting AI background removal...");
      runAiRemoval(file);
    } catch {
      setStatus("I could not open that image. Please try another file.");
    }
  };

  const runAiRemoval = async (file = sourceFile) => {
    if (!file) {
      setStatus("Upload an image first.");
      return;
    }

    try {
      setProcessing(true);
      setStatus("Preparing AI background remover...");
      const blob = await removeImageBackground(file, {
        model: "isnet_quint8",
        output: { format: "image/png", quality: 0.95, type: "foreground" },
        progress: (key, current, total) => {
          if (!total) {
            setStatus(`Loading AI asset: ${key}`);
            return;
          }
          const percent = Math.min(100, Math.round((current / total) * 100));
          setStatus(`Downloading AI model: ${percent}%`);
        },
      });
      const url = URL.createObjectURL(blob);
      const loaded = await loadImageUrl(url);
      setAiImageUrl((previousUrl) => {
        if (previousUrl) URL.revokeObjectURL(previousUrl);
        return url;
      });
      setAiImage(loaded);
      setRemoveBackground(true);
      setStatus("AI background removed. Choose a color, set file size, or export.");
    } catch (error) {
      console.error(error);
      setStatus("AI removal could not finish. Check your connection and try uploading again.");
    } finally {
      setProcessing(false);
    }
  };

  const renderImage = () => {
    const canvas = canvasRef.current;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const { width, height } = outputSize;
    const activeImage = removeBackground && aiImage ? aiImage : image;

    canvas.width = width;
    canvas.height = height;
    context.clearRect(0, 0, width, height);
    context.drawImage(activeImage, 0, 0, width, height);

    const fill = background === "custom" ? customColor : background;
    if (fill !== "transparent") {
      context.save();
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = fill;
      context.fillRect(0, 0, width, height);
      context.restore();
    }
  };

  const targetBytes = () => {
    const value = Number(targetSize);
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.round(value * (targetUnit === "MB" ? 1024 * 1024 : 1024));
  };

  const formattedSize = (bytes) => {
    if (!bytes) return "--";
    if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  };

  const ensureCanvas = () => {
    if (!canvasRef.current || !image) {
      setStatus("Upload an image first.");
      return null;
    }
    if (processing) {
      setStatus("Please wait for the AI background removal to finish.");
      return null;
    }
    if (removeBackground && !aiImage) {
      setStatus("AI result is not ready yet. Please wait for processing to finish.");
      return null;
    }
    renderImage();
    return canvasRef.current;
  };

  const exportPng = async () => {
    const canvas = ensureCanvas();
    if (!canvas) return;
    setStatus("Preparing PNG download...");
    const { blob } = await createSizedPng(canvas, targetBytes());
    setStatus(`PNG ready: ${formattedSize(blob.size)}.`);
    downloadBlob(blob, fileName(sourceFile.name, "edited", "png"));
  };

  const exportJpeg = async () => {
    const canvas = ensureCanvas();
    if (!canvas) return;
    setStatus("Compressing JPEG to your target size...");
    const { blob } = await createSizedJpeg(canvas, targetBytes());
    setStatus(`JPEG ready: ${formattedSize(blob.size)}.`);
    downloadBlob(blob, fileName(sourceFile.name, "edited", "jpg"));
  };

  const exportPdf = async () => {
    const canvas = ensureCanvas();
    if (!canvas) return;
    setStatus("Building compressed PDF...");
    const target = targetBytes();
    const result = await createSizedJpeg(canvas, target ? Math.round(target * 0.82) : null);
    const orientation = result.canvas.width >= result.canvas.height ? "landscape" : "portrait";
    const pdf = new jsPDF({ orientation, unit: "pt", format: [result.canvas.width, result.canvas.height] });
    const imageData = await blobToDataUrl(result.blob);
    pdf.addImage(imageData, "JPEG", 0, 0, result.canvas.width, result.canvas.height);
    const pdfBlob = pdf.output("blob");
    setStatus(`PDF ready: ${formattedSize(pdfBlob.size)}.`);
    downloadBlob(pdfBlob, fileName(sourceFile.name, "edited", "pdf"));
  };

  const convertPdfToJpeg = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      setPdfStatus("Reading PDF pages...");
      const bytes = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
      setPdfStatus(`Found ${pdf.numPages} page${pdf.numPages === 1 ? "" : "s"}. Creating JPEG download...`);

      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 2 });
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: context, viewport }).promise;
        const blob = await canvasToBlob(canvas, "image/jpeg", 0.92);
        downloadBlob(blob, fileName(file.name, `page-${pageNumber}`, "jpg"));
      }

      setPdfStatus("PDF converted. Your JPEG download should be ready.");
    } catch {
      setPdfStatus("I could not convert that PDF. Try a different PDF file.");
    } finally {
      event.target.value = "";
    }
  };

  return html`
    <main className="app-shell">
      <section className="workspace">
        <div className="topbar">
          <div>
            <p className="eyebrow">Rohit's Studio</p>
            <h1>Background Remover</h1>
          </div>
          <label className="upload-button">
            Upload image
            <input type="file" accept="image/*" onChange=${onImageUpload} />
          </label>
        </div>

        <div className="canvas-stage">
          ${image
            ? html`<canvas ref=${canvasRef} aria-label="Edited image preview"></canvas>`
            : html`<div className="empty-state">
                <strong>Upload a photo to start editing.</strong>
                <span>Remove the background, apply a studio color, control file size, and export from one place.</span>
              </div>`}
        </div>

        <div className="status-line">${status}</div>
      </section>

      <aside className="tools-panel">
        <div className="tools-header">
          <span>Editing Controls</span>
          <small>${processing ? "AI processing" : image ? "Ready" : "Waiting for upload"}</small>
        </div>

        <section className="panel-section">
          <h2>Background</h2>
          <label className="toggle-row">
            <input
              type="checkbox"
              checked=${removeBackground}
              onChange=${(event) => setRemoveBackground(event.target.checked)}
            />
            Remove background
          </label>

          <div className="color-grid">
            ${COLORS.map(
              (color) => html`
                <button
                  key=${color.value}
                  className=${`swatch ${background === color.value ? "active" : ""}`}
                  type="button"
                  onClick=${() => setBackground(color.value)}
                  title=${color.name}
                >
                  <span style=${{ background: color.value === "transparent" ? "linear-gradient(135deg,#fff 25%,#d1d5db 25%,#d1d5db 50%,#fff 50%,#fff 75%,#d1d5db 75%)" : color.value }}></span>
                  ${color.name}
                </button>
              `,
            )}
            <button
              className=${`swatch ${background === "custom" ? "active" : ""}`}
              type="button"
              onClick=${() => setBackground("custom")}
              title="Custom"
            >
              <span style=${{ background: customColor }}></span>
              Custom
            </button>
          </div>

          <label className="field-row">
            Custom color
            <input type="color" value=${customColor} onChange=${(event) => setCustomColor(event.target.value)} />
          </label>
        </section>

        <section className="panel-section">
          <h2>File Size</h2>
          <div className="file-size-grid">
            <label className="file-size-field">
              Target
              <input
                type="number"
                min="1"
                value=${targetSize}
                onChange=${(event) => setTargetSize(event.target.value)}
              />
            </label>
            <label className="file-size-field">
              Unit
              <select value=${targetUnit} onChange=${(event) => setTargetUnit(event.target.value)}>
                <option value="KB">KB</option>
                <option value="MB">MB</option>
              </select>
            </label>
          </div>
          <div className="size-readout">
            Target export: ${formattedSize(targetBytes())}
          </div>
          <p className="helper-text">JPEG and PDF compress toward the target. PNG may reduce dimensions because it is lossless.</p>
        </section>

        <section className="panel-section">
          <h2>Export Image</h2>
          <div className="button-grid">
            <button type="button" onClick=${exportPng}>PNG</button>
            <button type="button" onClick=${exportJpeg}>JPEG</button>
            <button type="button" onClick=${exportPdf}>PDF</button>
          </div>
        </section>

        <section className="panel-section">
          <h2>PDF to JPEG</h2>
          <label className="pdf-upload">
            Choose PDF
            <input type="file" accept="application/pdf" onChange=${convertPdfToJpeg} />
          </label>
          <p className="helper-text">${pdfStatus}</p>
        </section>
      </aside>
    </main>
  `;
}

createRoot(document.getElementById("root")).render(html`<${App} />`);
