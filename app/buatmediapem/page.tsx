"use client"

import { useState, useRef, useEffect } from "react"
import * as pdfjsLib from "pdfjs-dist"

interface RecordingHistory {
  id: string;
  blob: Blob;
  url: string;
  timestamp: string;
  uploadStatus?: "idle" | "uploading" | "success" | "error"
}

if (typeof window !== "undefined") {
  pdfjsLib.GlobalWorkerOptions.workerSrc = String("/pdf.worker.min.mjs");
}

interface ExtractedSlideData {
  title: string;
  subtitle: string;
  bullets: string[];
}

interface StudioTheme {
  id: string;
  name: string;
  bgGradientStart?: string;
  bgGradientEnd?: string;
  accentColor: string;
  textColor: string;
  subtitleColor: string;
  bulletColor: string;
  customImage?: HTMLImageElement | null;
}

const STUDIO_THEMES: StudioTheme[] = [
  { id: "dark-indigo", name: "Default Indigo", bgGradientStart: "#0f172a", bgGradientEnd: "#1e1b4b", accentColor: "#3b82f6", textColor: "#ffffff", subtitleColor: "#94a3b8", bulletColor: "#e2e8f0" },
  { id: "elegant-blue", name: "Elegant Blue", bgGradientStart: "#0a192f", bgGradientEnd: "#172a45", accentColor: "#64ffda", textColor: "#f8fafc", subtitleColor: "#8892b0", bulletColor: "#ccd6f6" },
  { id: "emerald-garden", name: "Emerald Garden", bgGradientStart: "#064e3b", bgGradientEnd: "#022c22", accentColor: "#34d399", textColor: "#f0fdf4", subtitleColor: "#a7f3d0", bulletColor: "#e6f4ea" },
  { id: "warm-charcoal", name: "Warm Charcoal", bgGradientStart: "#1c1917", bgGradientEnd: "#292524", accentColor: "#f59e0b", textColor: "#fafaf9", subtitleColor: "#a8a29e", bulletColor: "#e7e5e4" }
];

const DB_NAME = "StudioPresenterDB";
const STORE_NAME = "recordings";
const DB_VERSION = 1;
const BACKEND_URL = "https://backend.mejatika.com/api/upload";

export default function StudioHybridPresenter() {
  const [recording, setRecording] = useState(false);
  const [recordingsList, setRecordingsList] = useState<RecordingHistory[]>([]);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCamera, setSelectedCamera] = useState("");
  const [sourceMode, setSourceMode] = useState<'pdf' | 'screen' | 'pdf-animation'>('screen');
  const [activeTheme, setActiveTheme] = useState<StudioTheme>(STUDIO_THEMES[0]);
  const [customBgUrl, setCustomBgUrl] = useState<string | null>(null);

  // State Kamera & Visibilitas Frame Kamera di Layar Rekaman
  const [isCamOn, setIsCamOn] = useState<boolean>(false);
  const [showCamFrame, setShowCamFrame] = useState<boolean>(true);
  const streamRef = useRef<MediaStream | null>(null);

  // Efek visual lingkaran klik saja (tanpa suara otomatis)
  const clickEffectsRef = useRef<{ x: number; y: number; radius: number; alpha: number }[]>([]);

  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [currentSlide, setCurrentSlide] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(0);
  const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const slideCanvasCache = useRef<HTMLCanvasElement | null>(null);
  const slideAnimId = useRef<number | null>(null);
  const renderTaskRef = useRef<any>(null);

  const [animatedSlides, setAnimatedSlides] = useState<ExtractedSlideData[]>([
    {
      title: "Silakan Unggah PDF Anda",
      subtitle: "Teks akan otomatis diekstrak menjadi animasi studio",
      bullets: ["1. Unggah file PDF di panel kanan", "2. Sistem memindai teks dokumen", "3. Pilih Mode Teks untuk melihat hasil animasi"]
    }
  ]);
  const [textSlideIndex, setTextSlideIndex] = useState<number>(0);
  const textAnimProgress = useRef<number>(0);

  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);

  // Audio Context Ref untuk mixing suara mic & sistem
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioDestinationRef = useRef<MediaStreamAudioDestinationNode | null>(null);

  // TTS hanya dipakai jika tombol "Putar Voice" pada mode PDF-Animation diklik manual
  const speakText = (text: string) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

    const cleanText = text.replace(/[\r\n]+/g, ' ').replace(/[^\w\s.,?!áéíóúÁÉÍÓÚñÑ-]/gi, ' ').trim();
    if (!cleanText) return;

    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.lang = "id-ID";
    utterance.rate = 0.95;
    utterance.pitch = 1.0;

    utterance.onstart = () => setIsSpeaking(true);
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);

    window.speechSynthesis.speak(utterance);
  };

  const triggerClickRipple = (e?: React.MouseEvent) => {
    if (e && frameContainerRef.current) {
      const rect = frameContainerRef.current.getBoundingClientRect();
      const canvasX = (e.clientX - rect.left) * (1280 / rect.width);
      const canvasY = (e.clientY - rect.top) * (720 / rect.height);
      clickEffectsRef.current.push({ x: canvasX, y: canvasY, radius: 8, alpha: 1 });
    }
  };

  const stopVoice = () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      setIsSpeaking(false);
    }
  };

  const playCurrentSlideVoice = () => {
    const slide = animatedSlides[textSlideIndex];
    if (!slide) return;
    const fullTextToRead = `${slide.title}. ${slide.subtitle}. ${slide.bullets.join(". ")}`;
    speakText(fullTextToRead);
  };

  const [isSharing, setIsSharing] = useState(false);
  const [shareErrorMsg, setShareErrorMsg] = useState<string | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);

  const [showWhiteboard, setShowWhiteboard] = useState(false);
  const [isDrawing, setIsDrawing] = useState(false);
  const [penColor] = useState("#ef4444");
  const [penWidth] = useState(4);
  const [isEraser, setIsEraser] = useState(false);

  const [isToolbarVisible, setIsToolbarVisible] = useState(true);

  const [wbPos, setWbPos] = useState({ x: 50, y: 120, w: 560, h: 360 });
  const [isDraggingWb, setIsDraggingWb] = useState(false);

  const CAM_WIDTH = 320;
  const CAM_HEIGHT = 240;
  const [camPos, setCamPos] = useState({ x: 920, y: 440 });
  const [isDraggingCam, setIsDraggingCam] = useState(false);

  const dragStartRef = useRef({ x: 0, y: 0 });

  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const whiteboardCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const webcamVideoRef = useRef<HTMLVideoElement | null>(null);
  const frameContainerRef = useRef<HTMLDivElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const wbPosRef = useRef(wbPos);
  const camPosRef = useRef(camPos);
  useEffect(() => { wbPosRef.current = wbPos; }, [wbPos]);
  useEffect(() => { camPosRef.current = camPos; }, [camPos]);

  const triggerTextAnimation = () => {
    textAnimProgress.current = 0;
  };

  useEffect(() => {
    if (sourceMode === 'pdf-animation') {
      triggerTextAnimation();
    } else {
      stopVoice();
    }
  }, [textSlideIndex, sourceMode]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

      slideCanvasCache.current = document.createElement("canvas");
      screenVideoRef.current = document.createElement("video");
      screenVideoRef.current.autoplay = true;
      screenVideoRef.current.playsInline = true;
      screenVideoRef.current.muted = true;

      pdfCanvasRef.current = document.createElement("canvas");

      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = (event: any) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: "id" });
      };
      request.onsuccess = (event: any) => {
        const db = event.target.result;
        const transaction = db.transaction(STORE_NAME, "readonly");
        const store = transaction.objectStore(STORE_NAME);
        const getAllRequest = store.getAll();
        getAllRequest.onsuccess = () => {
          const items = getAllRequest.result || [];
          const formattedItems = items.map((item: any) => ({
            id: item.id, blob: item.blob, url: URL.createObjectURL(item.blob), timestamp: item.timestamp, uploadStatus: "idle" as const,
          }));
          setRecordingsList(formattedItems.sort((a: any, b: any) => b.id.localeCompare(a.id)));
        };
      };
    }

    return () => {
      stopVoice();
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, []);

  useEffect(() => {
    const initDevices = async () => {
      try {
        await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        const devices = await navigator.mediaDevices.enumerateDevices();
        const cameras = devices.filter((d) => d.kind === "videoinput");
        setVideoDevices(cameras);

        const droidCam = cameras.find((d) => d.label.toLowerCase().includes("droid"));
        if (droidCam) {
          setSelectedCamera(droidCam.deviceId);
          startCamera(droidCam.deviceId);
        } else if (cameras[0]) {
          setSelectedCamera(cameras[0].deviceId);
          startCamera(cameras[0].deviceId);
        }
      } catch (err) {
        console.error("Gagal inisialisasi perangkat:", err);
      }
    };

    initDevices();

    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  useEffect(() => {
    if (isCamOn && showCamFrame && streamRef.current && webcamVideoRef.current) {
      webcamVideoRef.current.srcObject = streamRef.current;
      webcamVideoRef.current.play().catch(() => {});
    }
  }, [isCamOn, showCamFrame]);

  const toggleCamera = () => {
    if (!isCamOn) {
      startCamera(selectedCamera);
      setShowCamFrame(true);
    } else if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setIsCamOn(false);
    }
  };

  const toggleCamFrameVisibility = () => {
    const nextState = !showCamFrame;
    setShowCamFrame(nextState);
    if (nextState && !isCamOn) {
      startCamera(selectedCamera);
    }
  };

  const startCamera = async (deviceId?: string) => {
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }

      const constraints: MediaStreamConstraints = {
        video: deviceId ? { deviceId: { exact: deviceId } } : true,
        audio: true,
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;

      if (webcamVideoRef.current) {
        webcamVideoRef.current.srcObject = stream;
        await webcamVideoRef.current.play();
      }
      setIsCamOn(true);
    } catch (err) {
      console.error("Gagal membuka kamera:", err);
      setIsCamOn(false);
    }
  };

  const handleCameraChange = (deviceId: string) => {
    setSelectedCamera(deviceId);
    if (isCamOn) {
      startCamera(deviceId);
    }
  };

  useEffect(() => {
    if (!pdfDoc || sourceMode !== 'pdf') return;

    let isCancelled = false;

    pdfDoc.getPage(currentSlide).then(async (page: any) => {
      if (isCancelled) return;

      const hiddenPdfCanvas = pdfCanvasRef.current;
      const cacheCanvas = slideCanvasCache.current;
      if (!hiddenPdfCanvas || !cacheCanvas) return;

      const pdfCtx = hiddenPdfCanvas.getContext("2d");
      const cacheCtx = cacheCanvas.getContext("2d");
      if (!pdfCtx || !cacheCtx) return;

      const viewport = page.getViewport({ scale: 1.5 });
      hiddenPdfCanvas.width = viewport.width;
      hiddenPdfCanvas.height = viewport.height;
      cacheCanvas.width = viewport.width;
      cacheCanvas.height = viewport.height;

      if (renderTaskRef.current) {
        try {
          await renderTaskRef.current.cancel();
        } catch (e) {}
      }

      const renderTask = page.render({ canvasContext: cacheCtx, viewport });
      renderTaskRef.current = renderTask;

      try {
        await renderTask.promise;
        renderTaskRef.current = null;

        if (slideAnimId.current) cancelAnimationFrame(slideAnimId.current);

        let opacity = 0;
        const animateSlide = () => {
          opacity += 0.08;
          if (opacity > 1) opacity = 1;

          pdfCtx.clearRect(0, 0, hiddenPdfCanvas.width, hiddenPdfCanvas.height);
          pdfCtx.globalAlpha = opacity;
          pdfCtx.drawImage(cacheCanvas, 0, 0);

          if (opacity < 1) {
            slideAnimId.current = requestAnimationFrame(animateSlide);
          }
        };
        animateSlide();
      } catch (err: any) {
        if (err?.name !== "RenderingCancelledException") {
          console.error("Error render PDF:", err);
        }
      }
    });

    return () => {
      isCancelled = true;
      if (slideAnimId.current) cancelAnimationFrame(slideAnimId.current);
    };
  }, [pdfDoc, currentSlide, sourceMode]);

  const startShareScreen = async () => {
    setShareErrorMsg(null);
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        setShareErrorMsg("Browser Anda tidak mendukung Share Screen atau halaman harus dibuka melalui HTTPS / localhost.");
        return;
      }

      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });

      screenStreamRef.current = stream;

      if (!screenVideoRef.current) {
        screenVideoRef.current = document.createElement("video");
        screenVideoRef.current.autoplay = true;
        screenVideoRef.current.playsInline = true;
        screenVideoRef.current.muted = true;
      }

      screenVideoRef.current.srcObject = stream;
      await screenVideoRef.current.play();

      setIsSharing(true);
      setSourceMode('screen');

      stream.getVideoTracks()[0].onended = () => {
        stopShareScreen();
      };
    } catch (err: any) {
      console.error("Gagal share screen:", err);
      if (err?.name !== "NotAllowedError") {
        setShareErrorMsg(`Gagal membuka pilihan layar: ${err?.message || "Izin ditolak"}`);
      }
    }
  };

  const stopShareScreen = () => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach(track => track.stop());
      screenStreamRef.current = null;
    }
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = null;
    }
    setIsSharing(false);
  };

  const handleBgImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const img = new Image();
    img.src = URL.createObjectURL(file);
    img.onload = () => {
      setCustomBgUrl(img.src);
      setActiveTheme({
        id: "custom-image",
        name: "Gambar Kustom",
        accentColor: "#3b82f6",
        textColor: "#ffffff",
        subtitleColor: "#cbd5e1",
        bulletColor: "#f1f5f9",
        customImage: img
      });
    };
  };

  useEffect(() => {
    const mainCanvas = mainCanvasRef.current;
    if (!mainCanvas) return;
    const ctx = mainCanvas.getContext("2d");
    let loopId: number;

    const renderStudioFrame = () => {
      if (!ctx || !mainCanvas) return;
      ctx.clearRect(0, 0, mainCanvas.width, mainCanvas.height);

      if (sourceMode === 'pdf' && pdfCanvasRef.current && pdfDoc) {
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(0, 0, 1280, 720);
        ctx.drawImage(pdfCanvasRef.current, 0, 0, 1280, 720);
      } else if (sourceMode === 'screen' && isSharing && screenVideoRef.current) {
        ctx.fillStyle = "#020617";
        ctx.fillRect(0, 0, 1280, 720);
        const vid = screenVideoRef.current;
        if (vid.videoWidth > 0 && vid.videoHeight > 0) {
          const scale = Math.min(1280 / vid.videoWidth, 720 / vid.videoHeight);
          const drawW = vid.videoWidth * scale;
          const drawH = vid.videoHeight * scale;
          const offsetX = (1280 - drawW) / 2;
          const offsetY = (720 - drawH) / 2;
          ctx.drawImage(vid, offsetX, offsetY, drawW, drawH);
        } else {
          ctx.drawImage(vid, 0, 0, 1280, 720);
        }
      } else if (sourceMode === 'pdf-animation') {
        if (activeTheme.id === "custom-image" && activeTheme.customImage) {
          ctx.drawImage(activeTheme.customImage, 0, 0, 1280, 720);
          ctx.fillStyle = "rgba(15, 23, 42, 0.65)";
          ctx.fillRect(0, 0, 1280, 720);
        } else if (activeTheme.bgGradientStart && activeTheme.bgGradientEnd) {
          const gradient = ctx.createLinearGradient(0, 0, 1280, 720);
          gradient.addColorStop(0, activeTheme.bgGradientStart);
          gradient.addColorStop(1, activeTheme.bgGradientEnd);
          ctx.fillStyle = gradient;
          ctx.fillRect(0, 0, 1280, 720);

          ctx.fillStyle = "rgba(255, 255, 255, 0.02)";
          ctx.beginPath(); ctx.arc(100, 100, 250, 0, Math.PI * 2); ctx.fill();
        }

        if (textAnimProgress.current < 1) {
          textAnimProgress.current += 0.02;
        }
        const progress = textAnimProgress.current;
        const currentData = animatedSlides[textSlideIndex];

        if (currentData) {
          const safePaddingX = 120;
          const maxTextWidth = 1040;

          ctx.save();
          ctx.globalAlpha = Math.min(1, progress * 1.5);

          ctx.fillStyle = activeTheme.accentColor;
          ctx.fillRect(safePaddingX, 155, 120 * Math.min(1, progress * 2), 6);

          ctx.font = "bold 44px sans-serif";
          ctx.fillStyle = activeTheme.textColor;
          ctx.textAlign = "left";
          const titleY = 130 - (1 - Math.min(1, progress * 2)) * 10;
          ctx.fillText(currentData.title, safePaddingX, titleY, maxTextWidth);
          ctx.restore();

          if (progress > 0.2) {
            ctx.save();
            ctx.globalAlpha = Math.min(1, (progress - 0.2) * 2);
            ctx.font = "italic 22px sans-serif";
            ctx.fillStyle = activeTheme.subtitleColor;
            ctx.fillText(currentData.subtitle, safePaddingX, 200, maxTextWidth);
            ctx.restore();
          }

          currentData.bullets.forEach((bullet, index) => {
            const triggerDelay = 0.3 + index * 0.12;
            if (progress > triggerDelay) {
              ctx.save();
              ctx.globalAlpha = Math.min(1, (progress - triggerDelay) * 3);
              ctx.font = "24px sans-serif";
              ctx.fillStyle = activeTheme.bulletColor;

              const bulletX = (safePaddingX + 30) + (1 - Math.min(1, (progress - triggerDelay) * 3)) * 15;
              const maxChar = 75;
              const displayText = bullet.length > maxChar ? bullet.substring(0, maxChar) + "..." : bullet;
              ctx.fillText(displayText, bulletX, 280 + index * 55, maxTextWidth - 30);
              ctx.restore();
            }
          });
        }
      } else {
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(0, 0, 1280, 720);
        ctx.font = "20px sans-serif";
        ctx.fillStyle = "#94a3b8";
        ctx.textAlign = "center";
        ctx.fillText("Klik tombol '🖥️ Pilih Layar / Browser' di kiri atas untuk memilih jendela", 640, 350);
        ctx.font = "14px sans-serif";
        ctx.fillStyle = "#64748b";
        ctx.fillText("Anda dapat memilih Tab Browser, Jendela Aplikasi, atau Seluruh Layar", 640, 380);
      }

      // Render Papan Tulis jika aktif
      if (showWhiteboard && whiteboardCanvasRef.current) {
        ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
        ctx.fillRect(wbPosRef.current.x, wbPosRef.current.y, wbPosRef.current.w, wbPosRef.current.h);
        ctx.drawImage(whiteboardCanvasRef.current, wbPosRef.current.x, wbPosRef.current.y, wbPosRef.current.w, wbPosRef.current.h);
      }

      // Render Frame Kamera HANYA JIKA isCamOn && showCamFrame === true
      if (webcamVideoRef.current && isCamOn && showCamFrame && webcamVideoRef.current.readyState >= 2) {
        const camX = camPosRef.current.x;
        const camY = camPosRef.current.y;
        const radius = 16;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(camX + radius, camY);
        ctx.lineTo(camX + CAM_WIDTH - radius, camY);
        ctx.quadraticCurveTo(camX + CAM_WIDTH, camY, camX + CAM_WIDTH, camY + radius);
        ctx.lineTo(camX + CAM_WIDTH, camY + CAM_HEIGHT - radius);
        ctx.quadraticCurveTo(camX + CAM_WIDTH, camY + CAM_HEIGHT, camX + CAM_WIDTH - radius, camY + CAM_HEIGHT);
        ctx.lineTo(camX + radius, camY + CAM_HEIGHT);
        ctx.quadraticCurveTo(camX, camY + CAM_HEIGHT, camX, camY + CAM_HEIGHT - radius);
        ctx.lineTo(camX, camY + radius);
        ctx.quadraticCurveTo(camX, camY, camX + radius, camY);
        ctx.closePath();

        ctx.clip();
        ctx.drawImage(webcamVideoRef.current, camX, camY, CAM_WIDTH, CAM_HEIGHT);
        ctx.restore();

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(camX + radius, camY);
        ctx.lineTo(camX + CAM_WIDTH - radius, camY);
        ctx.quadraticCurveTo(camX + CAM_WIDTH, camY, camX + CAM_WIDTH, camY + radius);
        ctx.lineTo(camX + CAM_WIDTH, camY + CAM_HEIGHT - radius);
        ctx.quadraticCurveTo(camX + CAM_WIDTH, camY + CAM_HEIGHT, camX + CAM_WIDTH - radius, camY + CAM_HEIGHT);
        ctx.lineTo(camX + radius, camY + CAM_HEIGHT);
        ctx.quadraticCurveTo(camX, camY + CAM_HEIGHT, camX, camY + CAM_HEIGHT - radius);
        ctx.lineTo(camX, camY + radius);
        ctx.quadraticCurveTo(camX, camY, camX + radius, camY);
        ctx.closePath();

        ctx.strokeStyle = "#3b82f6";
        ctx.lineWidth = 4;
        ctx.stroke();
        ctx.restore();
      }

      // Render Efek Lingkaran Klik Kursor (Visual tanpa suara)
      if (clickEffectsRef.current.length > 0) {
        clickEffectsRef.current.forEach((fx) => {
          ctx.save();
          ctx.beginPath();
          ctx.arc(fx.x, fx.y, fx.radius, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(56, 189, 248, ${fx.alpha})`;
          ctx.lineWidth = 4;
          ctx.stroke();
          ctx.restore();

          fx.radius += 2.5;
          fx.alpha -= 0.04;
        });
        clickEffectsRef.current = clickEffectsRef.current.filter((fx) => fx.alpha > 0);
      }

      loopId = requestAnimationFrame(renderStudioFrame);
    };

    loopId = requestAnimationFrame(renderStudioFrame);
    return () => cancelAnimationFrame(loopId);
  }, [sourceMode, pdfDoc, isSharing, showWhiteboard, isCamOn, showCamFrame, animatedSlides, textSlideIndex, activeTheme]);

  const saveToIndexedDB = (id: string, blob: Blob, timestamp: string) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = (event: any) => {
      const db = event.target.result;
      db.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).put({ id, blob, timestamp });
    };
  };

  const deleteRecording = (id: string) => {
    if (!confirm("Apakah Anda yakin ingin menghapus hasil rekaman ini?")) return;
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = (event: any) => {
      const db = event.target.result;
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      store.delete(id).onsuccess = () => {
        setRecordingsList((prev) => {
          const matched = prev.find(item => item.id === id);
          if (matched) URL.revokeObjectURL(matched.url);
          return prev.filter((item) => item.id !== id);
        });
      };
    };
  };

  const shareRecording = async (videoItem: RecordingHistory) => {
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        const cleanTimestamp = videoItem.timestamp.replace(/:/g, "-");
        const isMp4 = videoItem.blob.type.includes("mp4");
        const ext = isMp4 ? "mp4" : "webm";
        const file = new File([videoItem.blob], `Rekaman_${cleanTimestamp}.${ext}`, { type: videoItem.blob.type });
        await navigator.share({
          title: "Hasil Rekaman Kelas Studio",
          text: `Halo, berikut hasil rekaman materi kelas jam: ${videoItem.timestamp}`,
          files: [file],
        });
      } catch (err) {
        console.log("Berbagi dibatalkan:", err);
      }
    } else {
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        navigator.clipboard.writeText(videoItem.url);
      }
    }
  };

  const uploadVideoToBackend = async (videoItem: RecordingHistory) => {
    setRecordingsList((prev) => prev.map((item) => (item.id === videoItem.id ? { ...item, uploadStatus: "uploading" } : item)));
    const formData = new FormData();
    const isMp4 = videoItem.blob.type.includes("mp4");
    const ext = isMp4 ? "mp4" : "webm";
    formData.append("video", videoItem.blob, `Studio_Record_${videoItem.timestamp.replace(/:/g, "-")}.${ext}`);
    try {
      const response = await fetch(BACKEND_URL, { method: "POST", body: formData });
      if (!response.ok) throw new Error();
      setRecordingsList((prev) => prev.map((item) => (item.id === videoItem.id ? { ...item, uploadStatus: "success" } : item)));
    } catch {
      setRecordingsList((prev) => prev.map((item) => (item.id === videoItem.id ? { ...item, uploadStatus: "error" } : item)));
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const pdfjs = await import("pdfjs-dist");
      const arrayBuffer = await file.arrayBuffer();
      const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;

      setPdfDoc(pdf);
      setTotalPages(pdf.numPages);
      setCurrentSlide(1);

      const extractedSlides: ExtractedSlideData[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const textContent = await page.getTextContent();

        const lines: string[] = textContent.items
          .map((item: any) => item.str ? item.str.trim() : "")
          .filter((str: string) => str.length > 0);

        if (lines.length > 0) {
          const title = lines[0] || `Halaman ${i}`;
          const subtitle = lines[1] && lines[1].length < 60 ? lines[1] : `Dokumen: ${file.name}`;
          const rawBullets = lines.slice(subtitle === lines[1] ? 2 : 1, 8);
          const bullets = rawBullets.map((b) => (b.startsWith("•") || b.match(/^\d+\./) ? b : `• ${b}`));

          extractedSlides.push({
            title: title.length > 45 ? title.substring(0, 45) + "..." : title,
            subtitle,
            bullets: bullets.length > 0 ? bullets : ["Teks dokumen terdeteksi"]
          });
        }
      }

      if (extractedSlides.length > 0) {
        setAnimatedSlides(extractedSlides);
        setTextSlideIndex(0);
        setSourceMode('pdf-animation');
      } else {
        setSourceMode('pdf');
      }
    } catch (err) {
      console.error("Gagal memproses dokumen PDF:", err);
    }
  };

  const startDrawing = (e: React.MouseEvent<HTMLCanvasElement>) => {
    setIsDrawing(true);
    const ctx = whiteboardCanvasRef.current?.getContext("2d");
    if (!ctx) return;
    const rect = whiteboardCanvasRef.current!.getBoundingClientRect();
    ctx.beginPath();
    ctx.moveTo(
      (e.clientX - rect.left) * (whiteboardCanvasRef.current!.width / rect.width),
      (e.clientY - rect.top) * (whiteboardCanvasRef.current!.height / rect.height)
    );
  };

  const draw = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!isDrawing || !showWhiteboard) return;
    const canvas = whiteboardCanvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);

    if (isEraser) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.lineWidth = penWidth * 5;
    } else {
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = penColor;
      ctx.lineWidth = penWidth;
      ctx.lineCap = "round";
    }
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handleMouseDown = (type: "wb" | "cam", e: React.MouseEvent) => {
    e.stopPropagation();
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    if (type === "wb") setIsDraggingWb(true);
    if (type === "cam") setIsDraggingCam(true);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!frameContainerRef.current || (!isDraggingWb && !isDraggingCam)) return;
    const rect = frameContainerRef.current.getBoundingClientRect();
    const deltaX = (e.clientX - dragStartRef.current.x) * (1280 / rect.width);
    const deltaY = (e.clientY - dragStartRef.current.y) * (720 / rect.height);
    dragStartRef.current = { x: e.clientX, y: e.clientY };

    if (isDraggingWb) {
      setWbPos((p) => ({ ...p, x: Math.max(0, Math.min(1280 - p.w, p.x + deltaX)), y: Math.max(0, Math.min(720 - p.h, p.y + deltaY)) }));
    }
    if (isDraggingCam) {
      setCamPos((p) => ({ ...p, x: Math.max(0, Math.min(1280 - CAM_WIDTH, p.x + deltaX)), y: Math.max(0, Math.min(720 - CAM_HEIGHT, p.y + deltaY)) }));
    }
  };

  // --- FUNGSI PEREKAMAN AUDIO & VIDEO ---
  const startRecording = async () => {
    try {
      chunksRef.current = [];
      const mainCanvas = mainCanvasRef.current;
      if (!mainCanvas) return;

      const ctx = mainCanvas.getContext("2d");

      const forceRenderInterval = setInterval(() => {
        if (ctx && mainCanvas) {
          ctx.fillStyle = "rgba(255, 255, 255, 0.001)";
          ctx.fillRect(0, 0, 1, 1);
        }
      }, 33);

      const canvasStream = mainCanvas.captureStream(30);
      const outputStream = new MediaStream();

      canvasStream.getVideoTracks().forEach((track) => outputStream.addTrack(track));

      // Setup Audio Mixer lewat Web Audio API (Mikrofon + Audio Tab/Jendela Share Screen)
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const audioCtx = new AudioCtx();
      const dest = audioCtx.createMediaStreamDestination();
      audioContextRef.current = audioCtx;
      audioDestinationRef.current = dest;

      // 1. Ambil Mic
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const micSource = audioCtx.createMediaStreamSource(micStream);
        micSource.connect(dest);
      } catch (err) {
        console.warn("Mikrofon tidak terdeteksi/diizinkan.");
      }

      // 2. Ambil Screen Share Audio (jika ada audio tab/sistem yang dibagikan)
      if (screenStreamRef.current && screenStreamRef.current.getAudioTracks().length > 0) {
        const screenAudioSource = audioCtx.createMediaStreamSource(screenStreamRef.current);
        screenAudioSource.connect(dest);
      }

      dest.stream.getAudioTracks().forEach((track) => outputStream.addTrack(track));

      const supportedMimeTypes = [
        "video/mp4;codecs=h264,aac",
        "video/mp4;codecs=avc1,mp4a.40.2",
        "video/mp4",
        "video/webm;codecs=vp8,opus",
        "video/webm"
      ];

      let selectedMimeType = "";
      for (const mime of supportedMimeTypes) {
        if (MediaRecorder.isTypeSupported(mime)) {
          selectedMimeType = mime;
          break;
        }
      }

      const mediaRecorder = new MediaRecorder(outputStream, {
        mimeType: selectedMimeType || undefined,
        videoBitsPerSecond: 2500000
      });

      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      mediaRecorder.onstop = () => {
        clearInterval(forceRenderInterval);

        const isMp4 = selectedMimeType.includes("mp4");
        const
