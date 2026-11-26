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

  // State Mode Narasi Otomatis Aktivitas Kursor & Klik (Demo Aplikasi)
  const [autoNarrateCursor, setAutoNarrateCursor] = useState<boolean>(true);
  const [lastNarrationText, setLastNarrationText] = useState<string>("");
  const lastSpokenRef = useRef<{ text: string; time: number }>({ text: "", time: 0 });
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

  // Fungsi TTS Utama
  const speakText = (text: string, isAutoCursor = false) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

    const cleanText = text.replace(/[\r\n]+/g, ' ').replace(/[^\w\s.,?!áéíóúÁÉÍÓÚñÑ-]/gi, ' ').trim();
    if (!cleanText) return;

    // Cegah spam audio yang sama dalam waktu 2.5 detik jika dari sorotan kursor
    const now = Date.now();
    if (isAutoCursor && lastSpokenRef.current.text === cleanText && now - lastSpokenRef.current.time < 2500) {
      return;
    }

    lastSpokenRef.current = { text: cleanText, time: now };
    setLastNarrationText(cleanText);

    window.speechSynthesis.cancel();

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.lang = "id-ID";
    utterance.rate = 1.05;
    utterance.pitch = 1.0;

    utterance.onstart = () => setIsSpeaking(true);
    utterance.onend = () => setIsSpeaking(false);
    utterance.onerror = () => setIsSpeaking(false);

    window.speechSynthesis.speak(utterance);
  };

  // Helper untuk otomatis membacakan fungsi saat kursor menyorot atau mengklik fitur
  const handleFeatureHover = (description: string) => {
    if (autoNarrateCursor) {
      speakText(description, true);
    }
  };

  const handleFeatureClick = (description: string, e?: React.MouseEvent) => {
    if (e && frameContainerRef.current) {
      const rect = frameContainerRef.current.getBoundingClientRect();
      const canvasX = (e.clientX - rect.left) * (1280 / rect.width);
      const canvasY = (e.clientY - rect.top) * (720 / rect.height);
      clickEffectsRef.current.push({ x: canvasX, y: canvasY, radius: 8, alpha: 1 });
    }
    if (autoNarrateCursor) {
      speakText(description, false);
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
  const [camPos, setCamPos] = useState({ x: 920, y: 430 });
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
      playCurrentSlideVoice();
    } else if (!autoNarrateCursor) {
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
      handleFeatureClick("Kamera diaktifkan dan ditampilkan di layar rekaman.");
    } else if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setIsCamOn(false);
      handleFeatureClick("Kamera dimatikan.");
    }
  };

  const toggleCamFrameVisibility = () => {
    const nextState = !showCamFrame;
    setShowCamFrame(nextState);
    if (nextState && !isCamOn) {
      startCamera(selectedCamera);
    }
    handleFeatureClick(nextState ? "Frame kamera ditampilkan di layar." : "Frame kamera disembunyikan dari layar rekaman.");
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

  // Share Screen Browser / Tab / Jendela Aplikasi yang dipilih
  const startShareScreen = async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          cursor: "always",
        } as any,
        audio: true, // Menangkap audio tab browser / sistem jika dicentang user
      });
      screenStreamRef.current = stream;
      if (screenVideoRef.current) {
        screenVideoRef.current.srcObject = stream;
        await screenVideoRef.current.play();
      }
      setIsSharing(true);
      setSourceMode('screen');
      handleFeatureClick("Berbagi layar aktif. Silakan tunjukkan jendela aplikasi atau tab browser yang ingin diperkenalkan.");

      stream.getVideoTracks()[0].onended = () => stopShareScreen();
    } catch (err) {
      console.error("Gagal share screen:", err);
    }
  };

  const stopShareScreen = () => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach(track => track.stop());
      screenStreamRef.current = null;
    }
    setIsSharing(false);
    handleFeatureClick("Berbagi layar dihentikan.");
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
      handleFeatureClick("Latar belakang kustom berhasil diterapkan.");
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
        // Menjaga rasio aspek video share screen agar tidak gepeng
        const vid = screenVideoRef.current;
        if (vid.videoWidth > 0 && vid.videoHeight > 0) {
          const scale = Math.min(1280 / vid.videoWidth, (720 - 36) / vid.videoHeight);
          const drawW = vid.videoWidth * scale;
          const drawH = vid.videoHeight * scale;
          const offsetX = (1280 - drawW) / 2;
          const offsetY = ((720 - 36) - drawH) / 2;
          ctx.drawImage(vid, offsetX, offsetY, drawW, drawH);
        } else {
          ctx.drawImage(vid, 0, 0, 1280, 720 - 36);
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
        ctx.fillText("Klik 'Pilih Jendela / Browser' di panel kanan untuk mulai merekam demo aplikasi", 640, 350);
        ctx.font = "14px sans-serif";
        ctx.fillStyle = "#64748b";
        ctx.fillText("Atau unggah dokumen PDF untuk presentasi slide", 640, 380);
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

      // Render Efek Lingkaran Klik Kursor di dalam rekaman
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

      // Render Subtitle / Caption Narasi Otomatis di bawah layar jika sedang berbicara
      if (isSpeaking && lastNarrationText) {
        const captionH = 44;
        const captionY = 720 - 36 - captionH - 10;
        ctx.save();
        ctx.fillStyle = "rgba(2, 6, 23, 0.85)";
        ctx.roundRect(140, captionY, 1000, captionH, 10);
        ctx.fill();
        ctx.strokeStyle = "rgba(59, 130, 246, 0.5)";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.font = "600 15px sans-serif";
        ctx.fillStyle = "#e0f2fe";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const shortCaption = lastNarrationText.length > 95 ? lastNarrationText.substring(0, 95) + "..." : lastNarrationText;
        ctx.fillText(`🔊 ${shortCaption}`, 640, captionY + captionH / 2);
        ctx.restore();
      }

      // Footer
      const footerH = 36;
      ctx.fillStyle = "#020617";
      ctx.fillRect(0, 720 - footerH, 1280, footerH);

      ctx.font = "bold 13px sans-serif";
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(
        "Aplikasi Gratis Karya Siswa Sanpio Peminatan Informatika",
        640,
        720 - (footerH / 2)
      );

      loopId = requestAnimationFrame(renderStudioFrame);
    };

    loopId = requestAnimationFrame(renderStudioFrame);
    return () => cancelAnimationFrame(loopId);
  }, [sourceMode, pdfDoc, isSharing, showWhiteboard, isCamOn, showCamFrame, animatedSlides, textSlideIndex, activeTheme, isSpeaking, lastNarrationText]);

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
        setTimeout(() => {
          const firstSlide = extractedSlides[0];
          speakText(`${firstSlide.title}. ${firstSlide.subtitle}. ${firstSlide.bullets.join(". ")}`);
        }, 300);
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

      // Setup Audio Mixer lewat Web Audio API
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const audioCtx = new AudioCtx();
      const dest = audioCtx.createMediaStreamDestination();
      audioContextRef.current = audioCtx;
      audioDestinationRef.current = dest;

      // 1. Ambil Mic (termasuk menangkap suara speaker/TTS jika menggunakan speaker/stereo mix)
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false, // Dimatikan agar suara TTS dari speaker ikut tertangkap jelas jika tanpa headset
            noiseSuppression: false,
            autoGainControl: true,
          }
        });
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
        const finalType = isMp4 ? "video/mp4" : "video/webm";
        const blob = new Blob(chunksRef.current, { type: finalType });

        if (blob.size < 1000) return;

        const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const recordId = `rec-${Date.now()}`;

        saveToIndexedDB(recordId, blob, ts);
        setRecordingsList((prev) => [
          {
            id: recordId,
            blob,
            url: URL.createObjectURL(blob),
            timestamp: ts,
            uploadStatus: "idle",
          },
          ...prev,
        ]);
      };

      mediaRecorder.start(1000);
      setRecording(true);
      if (autoNarrateCursor) {
        speakText("Perekaman video demo aplikasi dimulai.");
      }
    } catch (err) {
      console.error("Gagal memulai rekaman:", err);
    }
  };

  return (
    <main
      onMouseMove={handleMouseMove}
      onMouseUp={() => { setIsDraggingWb(false); setIsDraggingCam(false); }}
      className="min-h-screen bg-slate-900 text-white p-6 flex flex-col items-center select-none overflow-x-hidden font-sans w-full"
    >
      <header className="w-full max-w-7xl flex flex-wrap justify-between items-center mb-6 border-b border-slate-800 pb-4 gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-blue-400">Studio Presentasi & Demo Aplikasi Pro</h1>
          <p className="text-xs text-slate-400 mt-1">Rekam jendela browser/aplikasi dengan narasi audio otomatis pada setiap aktivitas kursor.</p>
        </div>

        {/* Quick Toggle Bar di Header */}
        <div className="flex items-center gap-2 bg-slate-950 p-2 rounded-xl border border-slate-800">
          <button
            onMouseEnter={() => handleFeatureHover("Tombol untuk menampilkan atau menyembunyikan frame kamera dari layar rekaman.")}
            onClick={(e) => { toggleCamFrameVisibility(); handleFeatureClick("", e); }}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
              showCamFrame && isCamOn
                ? "bg-sky-600 text-white"
                : "bg-slate-800 text-slate-300 hover:bg-slate-700"
            }`}
          >
            {showCamFrame && isCamOn ? "👁️ Frame Kamera: TAMPIL" : "🙈 Frame Kamera: SEMBUNYI"}
          </button>

          <button
            onMouseEnter={() => handleFeatureHover("Mengaktifkan atau mematikan suara narasi otomatis saat kursor menyorot atau mengklik fitur.")}
            onClick={(e) => {
              const next = !autoNarrateCursor;
              setAutoNarrateCursor(next);
              if (next) speakText("Mode narasi otomatis sorotan kursor diaktifkan.");
              else stopVoice();
              handleFeatureClick("", e);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
              autoNarrateCursor
                ? "bg-emerald-600 text-white"
                : "bg-slate-800 text-slate-400 hover:bg-slate-700"
            }`}
          >
            {autoNarrateCursor ? "🗣️ Narasi Kursor: ON" : "🔇 Narasi Kursor: OFF"}
          </button>
        </div>
      </header>

      <div className="w-full max-w-7xl flex flex-col gap-4">
        <div
          ref={frameContainerRef}
          onClick={(e) => {
            if (sourceMode === 'screen' && isSharing) {
              handleFeatureClick("Menyorot dan mengklik area aplikasi yang sedang ditampilkan.", e);
            }
          }}
          className="relative w-full aspect-video bg-slate-950 rounded-2xl overflow-hidden border-2 border-slate-700 shadow-2xl flex items-center justify-center"
        >
          <canvas ref={mainCanvasRef} width={1280} height={720} className="w-full h-full object-contain pointer-events-none" />

          {sourceMode === 'pdf' && pdfDoc && (
            <div className="absolute bottom-12 left-1/2 transform -translate-x-1/2 z-30 bg-slate-900/90 border border-slate-700 backdrop-blur px-4 py-1.5 rounded-xl flex items-center gap-3 shadow-2xl">
              <button
                onMouseEnter={() => handleFeatureHover("Tombol halaman sebelumnya.")}
                onClick={(e) => { setCurrentSlide((p) => Math.max(1, p - 1)); handleFeatureClick("Pindah ke halaman sebelumnya.", e); }}
                disabled={currentSlide === 1}
                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 rounded-lg text-[11px]"
              >
                ◀ Prev
              </button>
              <span className="text-[11px] font-mono font-semibold text-blue-400">{currentSlide} / {totalPages}</span>
              <button
                onMouseEnter={() => handleFeatureHover("Tombol halaman berikutnya.")}
                onClick={(e) => { setCurrentSlide((p) => Math.min(totalPages, p + 1)); handleFeatureClick("Pindah ke halaman berikutnya.", e); }}
                disabled={currentSlide === totalPages}
                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 rounded-lg text-[11px]"
              >
                Next ▶
              </button>
            </div>
          )}

          {sourceMode === 'pdf-animation' && (
            <div className="absolute bottom-12 left-1/2 transform -translate-x-1/2 z-30 bg-slate-900/90 border border-slate-700 backdrop-blur px-4 py-1.5 rounded-xl flex items-center gap-3 shadow-2xl">
              <button
                onMouseEnter={() => handleFeatureHover("Kembali ke slide sebelumnya.")}
                onClick={(e) => { setTextSlideIndex(p => Math.max(0, p - 1)); handleFeatureClick("Slide sebelumnya.", e); }}
                disabled={textSlideIndex === 0}
                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 rounded-lg text-[11px]"
              >
                ◀ Prev
              </button>
              <span className="text-[11px] font-mono font-semibold text-indigo-400">Slide {textSlideIndex + 1} / {animatedSlides.length}</span>
              <button
                onMouseEnter={() => handleFeatureHover("Mengulang animasi teks slide.")}
                onClick={(e) => { triggerTextAnimation(); handleFeatureClick("Mengulang animasi teks.", e); }}
                className="px-2 py-1 bg-blue-600 hover:bg-blue-500 rounded-lg text-[10px] font-bold"
              >
                🔄 Replay
              </button>

              {!isSpeaking ? (
                <button onClick={playCurrentSlideVoice} className="px-2 py-1 bg-emerald-600 hover:bg-emerald-500 rounded-lg text-[10px] font-bold">🔊 Putar Voice</button>
              ) : (
                <button onClick={stopVoice} className="px-2 py-1 bg-red-600 hover:bg-red-500 rounded-lg text-[10px] font-bold">⏹️ Stop Voice</button>
              )}

              <button
                onMouseEnter={() => handleFeatureHover("Lanjut ke slide berikutnya.")}
                onClick={(e) => { setTextSlideIndex(p => Math.min(animatedSlides.length - 1, p + 1)); handleFeatureClick("Slide berikutnya.", e); }}
                disabled={textSlideIndex === animatedSlides.length - 1}
                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 rounded-lg text-[11px]"
              >
                Next ▶
              </button>
            </div>
          )}

          {/* Panel Kontrol Kanan */}
          <div className="absolute right-0 top-0 bottom-0 z-40 transition-transform duration-300 flex items-center h-full" style={{ transform: isToolbarVisible ? "translateX(0)" : "translateX(calc(100% - 14px))" }}>
            <button
              onMouseEnter={() => handleFeatureHover("Tombol untuk membuka atau menutup panel kontrol samping.")}
              onClick={() => setIsToolbarVisible(!isToolbarVisible)}
              className="bg-slate-800 border-2 border-r-0 border-slate-600 w-7 h-20 rounded-l-xl flex items-center justify-center text-xs text-blue-400 font-bold"
            >
              {isToolbarVisible ? "▶" : "◀"}
            </button>

            <div className="bg-slate-900/95 border-l border-slate-700 backdrop-blur rounded-l-2xl flex flex-col w-64 h-full shadow-2xl text-xs overflow-hidden">
              <div className="p-3 bg-slate-950/60 border-b border-slate-800 text-[11px] font-bold text-slate-300 text-center uppercase tracking-wider">⚙️ Panel Kontrol</div>

              <div className="p-3 flex flex-col gap-4 flex-1 overflow-y-auto custom-scrollbar">
                {/* Sumber Materi / Share Screen */}
                <div className="bg-slate-950 p-1.5 rounded-xl border border-slate-800 flex flex-col gap-2">
                  <span className="text-[9px] text-slate-400 font-bold uppercase px-1">Pilih Sumber Tampilan:</span>
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      onMouseEnter={() => handleFeatureHover("Mode berbagi layar jendela aplikasi atau tab browser.")}
                      onClick={(e) => { setSourceMode('screen'); handleFeatureClick("Memilih mode berbagi layar aplikasi.", e); }}
                      className={`py-1 text-[10px] text-center font-bold rounded transition-all ${sourceMode === 'screen' ? 'bg-blue-600 text-white shadow' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'}`}
                    >
                      🖥️ Layar
                    </button>
                    <button
                      onMouseEnter={() => handleFeatureHover("Mode presentasi dokumen PDF.")}
                      onClick={(e) => { setSourceMode('pdf'); handleFeatureClick("Memilih mode presentasi PDF.", e); }}
                      className={`py-1 text-[10px] text-center font-bold rounded transition-all ${sourceMode === 'pdf' ? 'bg-blue-600 text-white shadow' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'}`}
                    >
                      📄 PDF
                    </button>
                    <button
                      onMouseEnter={() => handleFeatureHover("Mode animasi teks otomatis dari PDF.")}
                      onClick={(e) => { setSourceMode('pdf-animation'); handleFeatureClick("Memilih mode animasi teks.", e); }}
                      className={`py-1 text-[10px] text-center font-bold rounded transition-all ${sourceMode === 'pdf-animation' ? 'bg-indigo-600 text-white shadow' : 'bg-slate-800 text-slate-400 hover:bg-slate-700'}`}
                    >
                      ✨ Teks
                    </button>
                  </div>

                  <div className="p-2 bg-slate-900 rounded-lg border border-slate-800 mt-1">
                    {sourceMode === 'screen' ? (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-[9px] text-sky-400 font-semibold">Bagikan Browser / Jendela:</span>
                        {!isSharing ? (
                          <button
                            onMouseEnter={() => handleFeatureHover("Klik untuk memilih tab browser atau jendela aplikasi yang akan direkam.")}
                            onClick={startShareScreen}
                            className="w-full py-2 bg-sky-600 hover:bg-sky-500 font-bold rounded text-[10px] text-white shadow"
                          >
                            🖥️ Pilih Jendela / Browser
                          </button>
                        ) : (
                          <button
                            onMouseEnter={() => handleFeatureHover("Klik untuk menghentikan berbagi layar.")}
                            onClick={stopShareScreen}
                            className="w-full py-1.5 bg-red-950 text-red-400 border border-red-800 font-bold rounded text-[10px]"
                          >
                            ⏹ Putus Share Screen
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        <span className="text-[9px] text-blue-400 font-semibold mb-1">Unggah Dokumen (PDF):</span>
                        <input
                          type="file"
                          accept="application/pdf"
                          onMouseEnter={() => handleFeatureHover("Pilih file PDF dari perangkat Anda.")}
                          onChange={handleFileUpload}
                          className="text-[9px] text-slate-400 cursor-pointer w-full"
                        />
                      </div>
                    )}
                  </div>
                </div>

                {sourceMode === 'pdf-animation' && (
                  <div className="bg-slate-950 p-2 rounded-xl border border-indigo-500/30 flex flex-col gap-2">
                    <span className="text-[9px] text-indigo-400 font-bold uppercase px-0.5">🎨 Tema Latar:</span>
                    <div className="grid grid-cols-2 gap-1">
                      {STUDIO_THEMES.map((theme) => (
                        <button
                          key={theme.id}
                          onMouseEnter={() => handleFeatureHover(`Tema warna ${theme.name}.`)}
                          onClick={(e) => { setActiveTheme(theme); handleFeatureClick(`Menerapkan tema ${theme.name}.`, e); }}
                          style={{ borderColor: activeTheme.id === theme.id ? theme.accentColor : "transparent" }}
                          className={`p-1.5 rounded border text-[10px] font-semibold text-left transition-all bg-slate-900 hover:bg-slate-800 ${activeTheme.id === theme.id ? 'text-white border-2' : 'text-slate-400'}`}
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="w-2.5 h-2.5 rounded-full inline-block" style={{ background: `linear-gradient(135deg, ${theme.bgGradientStart}, ${theme.bgGradientEnd})` }} />
                            <span className="truncate">{theme.name}</span>
                          </div>
                        </button>
                      ))}
                    </div>

                    <div className="border-t border-slate-800 pt-2 flex flex-col gap-1">
                      <span className="text-[9px] text-slate-400 font-semibold">🖼️ Unggah Background:</span>
                      <input type="file" accept="image/*" onChange={handleBgImageUpload} className="text-[9px] text-slate-400 cursor-pointer w-full" />
                    </div>
                  </div>
                )}

                {/* Kontrol Kamera & Visibilitas Frame */}
                <div className="flex flex-col gap-2 border-b border-slate-800 pb-3">
                  <label className="text-[9px] text-slate-400 font-bold uppercase">Kamera & Frame:</label>
                  <select
                    value={selectedCamera}
                    onMouseEnter={() => handleFeatureHover("Pilih perangkat kamera yang digunakan.")}
                    onChange={(e) => handleCameraChange(e.target.value)}
                    className="w-full py-1 px-2 bg-slate-950 text-slate-300 border border-slate-800 rounded text-[10px] font-medium focus:outline-none focus:border-blue-500 cursor-pointer"
                  >
                    {videoDevices.map((device) => (
                      <option key={device.deviceId} value={device.deviceId}>{device.label || `Kamera ${videoDevices.indexOf(device) + 1}`}</option>
                    ))}
                  </select>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onMouseEnter={() => handleFeatureHover("Menyalakan atau mematikan perangkat kamera.")}
                      onClick={toggleCamera}
                      className={`py-2 px-2 rounded-lg text-[10px] font-bold transition-all ${isCamOn ? "bg-emerald-600 text-white hover:bg-emerald-500" : "bg-red-950 border border-red-700 text-red-400 hover:bg-red-900"}`}
                    >
                      {isCamOn ? "📹 Cam: ON" : "🚫 Cam: OFF"}
                    </button>

                    <button
                      onMouseEnter={() => handleFeatureHover("Menampilkan atau menyembunyikan bingkai kamera pada hasil video rekaman.")}
                      onClick={toggleCamFrameVisibility}
                      className={`py-2 px-2 rounded-lg text-[10px] font-bold transition-all ${showCamFrame ? "bg-sky-600 text-white hover:bg-sky-500" : "bg-slate-800 border border-slate-600 text-slate-300 hover:bg-slate-700"}`}
                    >
                      {showCamFrame ? "👁️ Tampil" : "🙈 Sembunyi"}
                    </button>
                  </div>
                </div>

                {/* Papan Tulis */}
                <button
                  onMouseEnter={() => handleFeatureHover("Membuka atau menutup papan tulis interaktif untuk mencoret layar.")}
                  onClick={(e) => {
                    const next = !showWhiteboard;
                    setShowWhiteboard(next);
                    handleFeatureClick(next ? "Papan tulis interaktif dibuka." : "Papan tulis interaktif ditutup.", e);
                  }}
                  className={`py-2 px-2 rounded-lg font-semibold border text-[11px] flex items-center justify-center gap-1.5 ${showWhiteboard ? "bg-amber-600 border-amber-400 text-white" : "bg-slate-800 border-slate-700 text-slate-300"}`}
                >
                  {showWhiteboard ? "Papan Tulis: AKTIF" : "✏️ Buka Papan Tulis"}
                </button>

                {showWhiteboard && (
                  <div className="flex flex-col gap-1.5 bg-slate-950 p-2 rounded-lg border border-amber-500/30">
                    <div className="flex gap-1 justify-center">
                      <button
                        onMouseEnter={() => handleFeatureHover("Alat spidol untuk menggambar.")}
                        onClick={() => { setIsEraser(false); handleFeatureClick("Mode spidol aktif."); }}
                        className={`px-2 py-0.5 rounded text-[9px] font-bold ${!isEraser ? "bg-amber-500 text-slate-950" : "bg-slate-800 text-slate-400"}`}
                      >
                        Spidol
                      </button>
                      <button
                        onMouseEnter={() => handleFeatureHover("Alat penghapus coretan.")}
                        onClick={() => { setIsEraser(true); handleFeatureClick("Mode penghapus aktif."); }}
                        className={`px-2 py-0.5 rounded text-[9px] font-bold ${isEraser ? "bg-amber-500 text-slate-950" : "bg-slate-800 text-slate-400"}`}
                      >
                        Hapus
                      </button>
                    </div>
                    <button
                      onMouseEnter={() => handleFeatureHover("Membersihkan seluruh coretan pada papan tulis.")}
                      onClick={() => { whiteboardCanvasRef.current?.getContext("2d")?.clearRect(0, 0, 1280, 720); handleFeatureClick("Papan tulis dibersihkan."); }}
                      className="w-full py-0.5 bg-red-950/40 text-red-400 text-[9px] rounded border border-red-900/30"
                    >
                      Reset Halaman
                    </button>
                  </div>
                )}

                {/* Daftar Hasil Rekaman */}
                <div className="flex flex-col gap-2 flex-1">
                  <div className="text-[10px] text-green-400 font-bold uppercase border-b border-slate-800 pb-1">🎬 Hasil Perekaman</div>
                  {recordingsList.map((video) => {
                    const isMp4 = video.blob.type.includes("mp4");
                    const ext = isMp4 ? "mp4" : "webm";

                    return (
                      <div key={video.id} className="bg-slate-950 p-2 rounded-xl border border-slate-800 flex flex-col gap-1.5">
                        <div className="flex justify-between items-center">
                          <span className="text-[9px] text-slate-400 font-mono">Jam: {video.timestamp}</span>
                          <button onClick={() => deleteRecording(video.id)} className="text-[10px] text-red-400 hover:text-red-500 font-bold px-1 rounded">🗑️ Hapus</button>
                        </div>
                        <video src={video.url} controls className="w-full aspect-video rounded bg-black" />
                        <div className="grid grid-cols-3 gap-1 mt-0.5">
                          <button onClick={() => uploadVideoToBackend(video)} className="py-1 bg-blue-600 hover:bg-blue-500 rounded font-bold text-[9px] text-white">☁️ Server</button>
                          <button onClick={() => shareRecording(video)} className="py-1 bg-emerald-600 hover:bg-emerald-500 rounded font-bold text-[9px] text-white flex items-center justify-center gap-1">🔗 Bagikan</button>
                          <a href={video.url} download={`Rekaman-${video.timestamp}.${ext}`} className="py-1 bg-purple-600 hover:bg-purple-500 rounded font-bold text-[9px] text-white text-center flex items-center justify-center">💾 Unduh</a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {showWhiteboard && (
            <div style={{ left: `${(wbPos.x / 1280) * 100}%`, top: `${(wbPos.y / 720) * 100}%`, width: `${(wbPos.w / 1280) * 100}%`, height: `${(wbPos.h / 720) * 100}%` }} className="absolute z-10 border-2 border-amber-500 bg-slate-900/90 rounded-xl overflow-hidden flex flex-col shadow-2xl">
              <div onMouseDown={(e) => handleMouseDown("wb", e)} className="bg-amber-600/30 border-b border-amber-500/40 px-3 py-1 cursor-move text-[11px] text-amber-300 font-semibold">✋ Geser Papan Tulis</div>
              <canvas ref={whiteboardCanvasRef} width={wbPos.w} height={wbPos.h} onMouseDown={startDrawing} onMouseUp={() => setIsDrawing(false)} onMouseMove={draw} onMouseLeave={() => setIsDrawing(false)} className="w-full h-full cursor-crosshair" />
            </div>
          )}

          {/* Frame Kamera Hanya Muncul Jika isCamOn && showCamFrame === true */}
          {isCamOn && showCamFrame && (
            <div
              onMouseDown={(e) => handleMouseDown("cam", e)}
              onMouseEnter={() => handleFeatureHover("Frame kamera presenter. Dapat digeser posisinya.")}
              style={{ left: `${(camPos.x / 1280) * 100}%`, top: `${(camPos.y / 720) * 100}%`, width: `${(CAM_WIDTH / 1280) * 100}%`, height: `${(CAM_HEIGHT / 720) * 100}%` }}
              className="absolute z-20 cursor-move border-2 border-sky-400 rounded-2xl overflow-hidden shadow-2xl bg-slate-950 flex flex-col justify-center items-center"
            >
              <div className="w-full h-full relative">
                <video ref={webcamVideoRef} className="w-full h-full object-cover pointer-events-none rounded-2xl" autoPlay playsInline muted />
              </div>
            </div>
          )}

          {/* Tombol Mulai / Selesai Rekam */}
          <div className="absolute top-4 left-4 z-30 flex items-center gap-2">
            {!recording ? (
              <button
                onMouseEnter={() => handleFeatureHover("Mulai merekam layar presentasi atau demo aplikasi beserta suara.")}
                onClick={startRecording}
                className="px-4 py-2 bg-red-600 text-white font-bold rounded-xl text-xs flex items-center gap-2 transition hover:bg-red-500 shadow-md"
              >
                🔴 Mulai Rekam Video
              </button>
            ) : (
              <button
                onMouseEnter={() => handleFeatureHover("Hentikan perekaman dan simpan hasil video.")}
                onClick={() => {
                  if (autoNarrateCursor) speakText("Perekaman video selesai dan disimpan.");
                  mediaRecorderRef.current?.stop();
                  setRecording(false);
                }}
                className="px-4 py-2 bg-slate-900 text-red-400 border border-red-500 font-bold rounded-xl text-xs transition hover:bg-slate-800 animate-pulse"
              >
                ⏹ Selesai Rekam
              </button>
            )}
          </div>

        </div>
      </div>
    </main>
  );
}
