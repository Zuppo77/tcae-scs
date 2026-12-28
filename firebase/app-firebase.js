import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  collection,
  getDocs,
  Timestamp,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig, ADMIN_EMAIL } from "./firebase-config.js";

// Inicializar Firebase
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

// Endpoint de Google Apps Script (avisos de alta 24h, recordatorio 2h antes, caducidad 24h y confirmación anual)
const GAS_CORREOS_URL =
  "https://script.google.com/macros/s/AKfycbxEn50kOR45Rbjw-qGhHeR1cCIy3ZRH_9TXDl7vPu-dhYN4RL5R0WR97wS1yMHYItAd/exec";

async function llamarScriptCorreo(datos) {
  try {
    await fetch(GAS_CORREOS_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        clave: "tcae-scs-alta-24h",
        ...datos
      })
    });
  } catch (err) {
    console.warn("No se pudo comunicar con el script de correo:", err);
  }
}

// Estado global de sesión
const state = {
  user: null,
  isAdmin: false,
  alumnoActivo: false,
  estadoPago: null,
  primerNombre: "",
  nombreAlumno: "",
  caducaFecha: null,
  testActual: null,
  esSubtest: false,
  finalizado: false,
  modoActual: "estudio",
  preguntasActivas: [],
  indice: 0,
  respuestas: {},
  dudosas: new Set(),
  timerInterval: null,
  cloudDraftTimeout: null,
  segundosRestantes: 0,
  jsonPendiente: null
};

// Preguntas de ejemplo para probar la carga en Firestore en 1 clic
const TEMA_01_EJEMPLO = {
  id: "tema-01",
  titulo: "Tema 01 · Prevención de Riesgos Laborales (Ley 31/1995)",
  descripcion: "Test de demostración cargado en Firebase Firestore (público y gratuito).",
  gratis: true,
  totalPreguntas: 5,
  preguntas: [
    {
      id: 1,
      pregunta: "Según el artículo 14.5 de la Ley 31/1995 de Prevención de Riesgos Laborales, ¿cómo debe asumirse el coste de las medidas relativas a la seguridad y la salud en el trabajo?",
      opciones: [
        "Se comparte al 50 % entre la Administración y el trabajador.",
        "No deberá recaer en modo alguno sobre los trabajadores.",
        "Solo corre a cargo del trabajador cuando se trate de EPI.",
        "Depende del tipo de nombramiento del profesional."
      ],
      correcta: 1,
      explicacion: "El art. 14.5 de la Ley 31/1995 establece expresamente que el coste de las medidas relativas a la seguridad y la salud en el trabajo no deberá recaer en modo alguno sobre los trabajadores."
    },
    {
      id: 2,
      pregunta: "De acuerdo con la Ley 31/1995, ¿cuál de los siguientes es un deber de los trabajadores en materia de prevención de riesgos laborales (art. 29)?",
      opciones: [
        "Financiar sus propios equipos de protección individual.",
        "Utilizar correctamente los medios y equipos de protección facilitados por el empresario, de acuerdo con las instrucciones recibidas.",
        "Elaborar el plan de prevención del centro sanitario.",
        "Sustituir al servicio de prevención en la evaluación inicial de riesgos."
      ],
      correcta: 1,
      explicacion: "El art. 29.2 de la Ley 31/1995 obliga al trabajador a usar adecuadamente máquinas, herramientas y equipos de protección conforme a las instrucciones."
    },
    {
      id: 3,
      pregunta: "Conforme al artículo 22 de la Ley 31/1995, la vigilancia periódica del estado de salud de los trabajadores por parte del empresario tendrá carácter:",
      opciones: [
        "Obligatorio en todos los casos sin excepciones.",
        "Voluntario para el trabajador como regla general, salvo los supuestos expresamente previstos por la ley.",
        "Exclusivamente voluntario para el empresario.",
        "Prohibido salvo baja médica previa."
      ],
      correcta: 1,
      explicacion: "Art. 22.1 Ley 31/1995: solo podrá llevarse a cabo cuando el trabajador preste su consentimiento, salvo excepciones tasadas (evaluar efectos de condiciones de trabajo o riesgo para sí mismo o terceros)."
    },
    {
      id: 4,
      pregunta: "Según el artículo 21 de la Ley 31/1995, ante un riesgo grave e inminente para su vida o su salud, el trabajador tendrá derecho a:",
      opciones: [
        "Esperar autorización escrita del Director Médico antes de abandonar el puesto.",
        "Interrumpir su actividad y abandonar el lugar de trabajo, en caso necesario, cuando considere que dicha actividad entraña un riesgo grave e inminente.",
        "Continuar trabajando hasta finalizar el turno.",
        "Solicitar únicamente un cambio de turno la semana siguiente."
      ],
      correcta: 1,
      explicacion: "Art. 21.2 Ley 31/1995: el trabajador tiene derecho a interrumpir su actividad y abandonar el lugar de trabajo en caso de riesgo grave e inminente."
    },
    {
      id: 5,
      pregunta: "¿Qué principio de la acción preventiva figura en el artículo 15.1 de la Ley 31/1995?",
      opciones: [
        "Adoptar medidas que antepongan la protección individual a la colectiva.",
        "Adoptar medidas que antepongan la protección colectiva a la individual.",
        "Evaluar los riesgos únicamente tras producirse un accidente laboral.",
        "Sustituir la formación por carteles informativos."
      ],
      correcta: 1,
      explicacion: "Art. 15.1.h) Ley 31/1995: adoptar medidas que antepongan la protección colectiva a la individual."
    }
  ]
};

// ==================== UTILIDADES ====================
function formatearFecha(ts) {
  if (!ts) return "—";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function mostrarAviso(mensaje, tipo = "info") {
  const toast = document.getElementById("fb-toast");
  if (!toast) return;
  toast.textContent = mensaje;
  toast.className =
    "fixed bottom-5 left-1/2 -translate-x-1/2 z-[70] px-4 py-3 rounded-2xl text-xs sm:text-sm font-semibold shadow-xl border transition-all " +
    (tipo === "error"
      ? "bg-red-50 border-red-200 text-red-900"
      : tipo === "ok"
      ? "bg-emerald-50 border-emerald-200 text-emerald-900"
      : "bg-slate-900 border-slate-700 text-white");
  toast.classList.remove("hidden");
  clearTimeout(window.__fbToastTimer);
  window.__fbToastTimer = setTimeout(() => toast.classList.add("hidden"), 3500);
}

// ==================== AUTENTICACIÓN CON GOOGLE ====================
async function iniciarSesionGoogle() {
  try {
    await signInWithPopup(auth, googleProvider);
    cerrarModalBloqueo();
  } catch (err) {
    console.error(err);
    if (err.code === "auth/unauthorized-domain") {
      mostrarAviso("Este dominio no está autorizado en Firebase Auth (añádelo en Authentication → Configuración → Dominios autorizados).", "error");
    } else if (err.code !== "auth/popup-closed-by-user") {
      mostrarAviso("No se pudo iniciar sesión con Google: " + err.message, "error");
    }
  }
}

async function cerrarSesionGoogle() {
  await signOut(auth);
  mostrarAviso("Sesión cerrada correctamente.");
}

async function verificarEstadoAlumno(user) {
  state.isAdmin = false;
  state.alumnoActivo = false;
  state.estadoPago = null;
  state.primerNombre = "";
  state.nombreAlumno = "";
  state.caducaFecha = null;

  if (!user || !user.email) return;
  const email = user.email.toLowerCase();

  if (email === ADMIN_EMAIL.toLowerCase()) {
    state.isAdmin = true;
    state.alumnoActivo = true;
    state.estadoPago = "admin";
  }

  try {
    const ref = doc(db, "alumnos", email);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      const tipoPrevio = data.estadoPago || "pagado_anual";
      state.estadoPago = tipoPrevio;
      state.primerNombre = (data.nombre || "").trim();
      state.nombreAlumno = [data.nombre, data.apellidos].filter(Boolean).join(" ");
      const ahora = new Date();
      const caduca = data.caduca && data.caduca.toDate ? data.caduca.toDate() : null;
      if (!data.activo) {
        state.estadoPago = "pausado";
      } else if (caduca && caduca > ahora) {
        state.alumnoActivo = true;
        state.caducaFecha = caduca;
      } else if (caduca && caduca <= ahora) {
        state.estadoPago = tipoPrevio === "pendiente_bizum_24h" ? "caducado_24h" : "caducado_anual";
      }
    }
  } catch (err) {
    console.warn("No se pudo leer ficha de alumno:", err.code || err.message);
  }
}

function actualizarUIAuth() {
  const btnLogin = document.getElementById("fb-auth-btn");
  const userBox = document.getElementById("fb-user-box");
  const userName = document.getElementById("fb-user-name");
  const userBadge = document.getElementById("fb-user-badge");
  const navAdmin = document.getElementById("nav-admin-link");
  const mobileNavAdmin = document.getElementById("mobile-nav-admin-link");

  if (!state.user) {
    if (btnLogin) btnLogin.classList.remove("hidden");
    if (userBox) userBox.classList.add("hidden");
    if (navAdmin) navAdmin.classList.add("hidden");
    if (mobileNavAdmin) mobileNavAdmin.classList.add("hidden");
    return;
  }

  if (btnLogin) btnLogin.classList.add("hidden");
  if (userBox) {
    userBox.classList.remove("hidden");
    userBox.classList.add("flex");
  }
  if (userName) userName.textContent = state.user.email;

  if (userBadge) {
    if (state.isAdmin) {
      userBadge.textContent = "Admin";
      userBadge.className = "px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-extrabold uppercase";
    } else if (state.alumnoActivo && state.estadoPago === "pendiente_bizum_24h") {
      userBadge.textContent = "Acceso 24 h (pendiente Bizum)";
      userBadge.className = "px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-extrabold";
    } else if (state.alumnoActivo) {
      userBadge.textContent = state.caducaFecha ? `Activo · ${formatearFecha(state.caducaFecha)}` : "Alumno activo";
      userBadge.className = "px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold";
    } else {
      userBadge.textContent = "Cuenta gratuita";
      userBadge.className = "px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold";
    }
  }

  // Sincronizar tarjeta de alta 48h en la sección #acceso (no autorrellenar si es la cuenta Admin)
  const inputGmailAlta = document.getElementById("alta-gmail");
  if (inputGmailAlta && state.user?.email && !state.isAdmin && !inputGmailAlta.value) {
    inputGmailAlta.value = state.user.email;
  }
  actualizarCajaAlta48h();

  if (navAdmin) navAdmin.classList.toggle("hidden", !state.isAdmin);
  if (mobileNavAdmin) mobileNavAdmin.classList.toggle("hidden", !state.isAdmin);
}

function actualizarCajaAlta48h() {
  const formAlta = document.getElementById("form-alta-48h");
  const boxActiva = document.getElementById("alta-48h-confirmacion");
  const txtActiva = document.getElementById("alta-48h-confirmacion-texto");
  if (!formAlta || !boxActiva) return;

  if (state.user && state.alumnoActivo && !state.isAdmin) {
    formAlta.classList.add("hidden");
    boxActiva.classList.remove("hidden");
    if (state.estadoPago === "pendiente_bizum_24h") {
      txtActiva.innerHTML = `Tu cuenta <strong>${state.user.email}</strong> ya tiene <strong>todo el temario y los 20 simulacros desbloqueados durante 24 horas</strong> (hasta el ${formatearFecha(state.caducaFecha)}). Ya te hemos enviado a tu correo las instrucciones automáticas para realizar el Bizum de <strong>25 €</strong> y dejar activado tu año completo.`;
    } else {
      txtActiva.innerHTML = `Tu cuenta <strong>${state.user.email}</strong> tiene el <strong>acceso anual completo activo</strong> hasta el <strong>${formatearFecha(state.caducaFecha)}</strong>. ¡Mucho ánimo con el estudio!`;
    }
  } else {
    formAlta.classList.remove("hidden");
    boxActiva.classList.add("hidden");
  }
}

// ==================== PROGRESO EN LA NUBE ====================
async function cargarProgresoNube() {
  if (!state.user || !state.user.email) return;
  try {
    const snap = await getDoc(doc(db, "progreso", state.user.email.toLowerCase()));
    if (snap.exists() && typeof window.__sincronizarProgresoDesdeNube === "function") {
      window.__sincronizarProgresoDesdeNube(snap.data());
    }
  } catch (err) {
    console.warn("Progreso nube:", err.message);
  }
}

window.__guardarProgresoEnNube = async function (payloadOrTemas, simsLegacy) {
  if (!state.user || !state.user.email) return;
  try {
    const docData =
      Array.isArray(payloadOrTemas)
        ? { temas: payloadOrTemas, simulacros: simsLegacy || [], actualizadoEl: serverTimestamp() }
        : { ...payloadOrTemas, actualizadoEl: serverTimestamp() };

    await setDoc(doc(db, "progreso", state.user.email.toLowerCase()), docData);
  } catch (err) {
    console.warn("No se pudo guardar progreso en nube:", err.message);
  }
};

// ==================== AUTOGUARDADO Y FAVORITAS ====================
function obtenerFavKeyPregunta(p, idx) {
  if (p && p.favKey) return p.favKey;
  const origenId = (p && p.origenTestId) || state.testActual?.id || "test";
  return `${origenId}__${p?.id ?? idx}`;
}

function guardarBorradorEnCurso(subirNubeInmediato = false) {
  if (state.esSubtest || state.finalizado || !state.testActual?.id || state.testActual?.esEspecial) return;
  const numResp = Object.keys(state.respuestas || {}).length;
  if (numResp === 0) return;

  const borrador = {
    modo: state.modoActual,
    indice: state.indice,
    respuestas: { ...state.respuestas },
    dudosas: [...state.dudosas],
    segundosRestantes: state.segundosRestantes || 0,
    totalPreguntas: state.preguntasActivas.length,
    actualizadoMs: Date.now()
  };

  window.__estudioAPI?.guardarBorrador(state.testActual.id, borrador, subirNubeInmediato);

  if (!subirNubeInmediato) {
    if (state.cloudDraftTimeout) clearTimeout(state.cloudDraftTimeout);
    state.cloudDraftTimeout = setTimeout(() => {
      window.__estudioAPI?.guardarBorrador(state.testActual.id, borrador, true);
    }, 4500);
  }
}

// ==================== VISOR DE TESTS INTEGRADO ====================
function abrirModalBloqueo(tituloTest) {
  const modal = document.getElementById("fb-modal-bloqueo");
  const tituloEl = document.getElementById("fb-modal-bloqueo-titulo");
  const descEl = document.getElementById("fb-modal-bloqueo-desc");
  const btnGoogle = document.getElementById("fb-modal-btn-google");
  const btnAcceso = document.getElementById("fb-modal-btn-acceso");

  if (tituloEl) tituloEl.textContent = tituloTest || "Contenido exclusivo para alumnos";
  const saludo = state.primerNombre ? `¡Hola, <strong>${state.primerNombre}</strong>!` : "¡Hola!";

  if (state.user && !state.alumnoActivo) {
    if (btnGoogle) btnGoogle.classList.add("hidden");

    if (state.estadoPago === "caducado_24h") {
      if (descEl) {
        descEl.innerHTML = `${saludo} Tu periodo gratuito de prueba de 24 horas con <strong>${state.user.email}</strong> ha finalizado al quedar pendiente el pago de la inscripción anual (<strong>25 €</strong>).<br><br>No te preocupes, <strong>todo tu progreso sigue guardado</strong>. Puedes completar el pago por Bizum con las instrucciones que te enviamos por correo (y si ya lo has realizado, escríbenos para activarte el año completo enseguida).`;
      }
      if (btnAcceso) {
        const asunto = encodeURIComponent("Confirmación Bizum acceso anual · Test Online TCAE SCS");
        const cuerpo = encodeURIComponent(`Hola,\n\nQuería activar mi acceso anual de 25 € para mi cuenta ${state.user.email}.\n\n¡Gracias!`);
        btnAcceso.href = `mailto:${ADMIN_EMAIL}?subject=${asunto}&body=${cuerpo}`;
        btnAcceso.textContent = "✉️ Contactar / Ya he realizado el Bizum";
      }
    } else if (state.estadoPago === "caducado_anual" || state.estadoPago === "pausado") {
      if (descEl) {
        descEl.innerHTML = `${saludo} El acceso completo de tu cuenta <strong>${state.user.email}</strong> está pendiente de renovación o confirmación de pago (<strong>25 € / año</strong>).<br><br>Tu progreso sigue guardado; escríbenos a <strong>${ADMIN_EMAIL}</strong> y estaremos encantados de reactivártelo.`;
      }
      if (btnAcceso) {
        btnAcceso.href = `mailto:${ADMIN_EMAIL}?subject=${encodeURIComponent("Renovar acceso anual · Test Online TCAE SCS")}`;
        btnAcceso.textContent = "✉️ Escribir para reactivar mi cuenta";
      }
    } else {
      // Ha iniciado sesión con Google arriba pero aún no ha realizado el pago ni activado sus 24 h
      if (descEl) {
        descEl.innerHTML = `¡Hola! Has iniciado sesión con <strong>${state.user.email}</strong>, pero este test aún no está disponible porque todavía no se ha realizado el pago del acceso anual (<strong>25 €/año</strong>).<br><br>Si quieres probarlo ahora mismo sin compromiso, puedes <strong>activar 24 horas gratis de acceso completo</strong> en el formulario inferior y decidir después.`;
      }
      if (btnAcceso) {
        btnAcceso.href = "#acceso";
        btnAcceso.textContent = "⚡ Activar 24 h gratis / Acceso anual (25 €)";
      }
    }
  } else {
    if (descEl) {
      descEl.innerHTML = `¡Hola! Este cuestionario forma parte del acceso completo (24 temas + 8 bloques de Legislación + 20 simulacros por un pago único de <strong>25 €/año</strong>).<br><br>Si ya eres alumno/a, inicia sesión con Google; y si aún no tienes cuenta activa, puedes <strong>probar toda la web gratis durante 24 horas</strong> antes de realizar el pago.`;
    }
    if (btnGoogle) btnGoogle.classList.remove("hidden");
    if (btnAcceso) {
      btnAcceso.href = "#acceso";
      btnAcceso.textContent = "⚡ Probar 24 h gratis / Acceso anual (25 €)";
    }
  }
  if (modal) modal.classList.remove("hidden");
}

function cerrarModalBloqueo() {
  const modal = document.getElementById("fb-modal-bloqueo");
  if (modal) modal.classList.add("hidden");
}

window.abrirTestFirebase = async function (testId, tituloFallback, urlGoogleFormFallback) {
  mostrarAviso("Cargando test desde Firebase...", "info");
  try {
    const snap = await getDoc(doc(db, "tests", testId));
    if (!snap.exists()) {
      if (state.isAdmin) {
        mostrarAviso(`"${testId}" aún no está subido a Firestore. Súbelo desde Panel Admin → Importar JSON.`, "info");
      } else if (urlGoogleFormFallback) {
        window.open(urlGoogleFormFallback, "_blank", "noopener,noreferrer");
      } else {
        mostrarAviso("Este test aún se está preparando en la plataforma.", "info");
      }
      return;
    }

    const data = snap.data();
    if (!data.preguntas || data.preguntas.length === 0) {
      mostrarAviso("Este test no contiene preguntas todavía.", "error");
      return;
    }

    state.testActual = { id: testId, ...data };
    abrirSelectorModoVisor(state.testActual);
  } catch (err) {
    if (err.code === "permission-denied") {
      abrirModalBloqueo(tituloFallback);
    } else {
      console.error(err);
      mostrarAviso("Error al cargar el test: " + err.message, "error");
    }
  }
};

function abrirSelectorModoVisor(test) {
  const overlay = document.getElementById("fb-quiz-overlay");
  document.getElementById("fb-quiz-mode-screen").classList.remove("hidden");
  document.getElementById("fb-quiz-play-screen").classList.add("hidden");
  document.getElementById("fb-quiz-result-screen").classList.add("hidden");

  document.getElementById("fb-mode-title").textContent = test.titulo || test.id;
  const esSimulacroOficial = (test.preguntas?.length || 0) === 110 || test.esSimulacroOficial;
  const textoPreg = esSimulacroOficial
    ? "100 preguntas + 10 de reserva (convocatoria oficial)"
    : `${test.preguntas.length} pregunta${test.preguntas.length === 1 ? "" : "s"}`;
  document.getElementById("fb-mode-meta").textContent = test.esEspecial
    ? `${textoPreg} guardadas para repaso personalizado`
    : `${textoPreg} · ${test.gratis ? "Acceso gratuito" : "Acceso alumnos"}`;

  // Mostrar mejor nota e intentos si existen
  const statsEl = document.getElementById("fb-mode-stats");
  const stat = !test.esEspecial ? window.__estudioAPI?.obtenerEstadistica(test.id) : null;
  if (statsEl) {
    if (stat && stat.intentos > 0) {
      statsEl.textContent = `🏆 Mejor nota: ${Number(stat.mejorNota).toFixed(1)} / 10 · ${stat.intentos} ${stat.intentos === 1 ? "intento" : "intentos"} (última: ${Number(stat.ultimaNota).toFixed(1)})`;
      statsEl.classList.remove("hidden");
    } else {
      statsEl.classList.add("hidden");
    }
  }

  // Mostrar bloque "Continuar donde lo dejé" si hay un borrador activo
  const resumeBox = document.getElementById("fb-resume-box");
  const resumeMeta = document.getElementById("fb-resume-meta");
  const borrador = !test.esEspecial ? window.__estudioAPI?.obtenerBorrador(test.id) : null;
  const numRespondidas = borrador && borrador.respuestas ? Object.keys(borrador.respuestas).length : 0;

  if (resumeBox && borrador && numRespondidas > 0) {
    const modoTxt = borrador.modo === "examen" ? "Modo Examen Real" : "Modo Estudio";
    let relojTxt = "";
    if (borrador.modo === "examen" && borrador.segundosRestantes > 0) {
      const mm = String(Math.floor(borrador.segundosRestantes / 60)).padStart(2, "0");
      const ss = String(borrador.segundosRestantes % 60).padStart(2, "0");
      relojTxt = ` · ⏱️ ${mm}:${ss} restantes`;
    }
    const totalVis = borrador.totalPreguntas > 100 ? 100 : (borrador.totalPreguntas || test.preguntas.length);
    if (resumeMeta) {
      resumeMeta.textContent = `${modoTxt} · Pregunta ${Math.min((borrador.indice || 0) + 1, totalVis)} · ${numRespondidas} de ${totalVis} respondidas${relojTxt}`;
    }
    resumeBox.classList.remove("hidden");
  } else if (resumeBox) {
    resumeBox.classList.add("hidden");
  }

  overlay.classList.remove("hidden");
  document.body.classList.add("overflow-hidden");
}

function cerrarVisorTest() {
  guardarBorradorEnCurso(true);
  if (state.timerInterval) clearInterval(state.timerInterval);
  if (state.cloudDraftTimeout) clearTimeout(state.cloudDraftTimeout);
  document.getElementById("fb-quiz-overlay").classList.add("hidden");
  document.body.classList.remove("overflow-hidden");
}

function empezarTestVisor(modo, preguntasPersonalizadas = null, borrador = null) {
  state.modoActual = modo;
  state.esSubtest = Boolean(preguntasPersonalizadas) || Boolean(state.testActual?.esEspecial);
  state.finalizado = false;
  state.preguntasActivas = preguntasPersonalizadas
    ? [...preguntasPersonalizadas]
    : [...state.testActual.preguntas];

  if (borrador) {
    state.indice = Math.min(Math.max(0, borrador.indice || 0), state.preguntasActivas.length - 1);
    state.respuestas = { ...(borrador.respuestas || {}) };
    state.dudosas = new Set(borrador.dudosas || []);
  } else {
    state.indice = 0;
    state.respuestas = {};
    state.dudosas = new Set();
    if (!state.esSubtest && state.testActual?.id) {
      window.__estudioAPI?.borrarBorrador(state.testActual.id, false);
    }
  }

  document.getElementById("fb-quiz-mode-screen").classList.add("hidden");
  document.getElementById("fb-quiz-result-screen").classList.add("hidden");
  document.getElementById("fb-quiz-play-screen").classList.remove("hidden");

  const badge = document.getElementById("fb-q-mode-badge");
  const timerEl = document.getElementById("fb-q-timer");

  if (state.timerInterval) clearInterval(state.timerInterval);
  if (modo === "examen") {
    badge.textContent = "Modo Examen Real";
    badge.className = "px-3 py-1 rounded-full bg-amber-600 text-white text-xs font-bold";
    const duracionPorDefecto =
      state.preguntasActivas.length >= 100 ? 120 * 60 : Math.max(300, state.preguntasActivas.length * 60);
    state.segundosRestantes =
      borrador && borrador.modo === "examen" && borrador.segundosRestantes > 0
        ? borrador.segundosRestantes
        : duracionPorDefecto;
    timerEl.classList.remove("hidden");
    timerEl.classList.add("inline-flex");
    actualizarRelojVisor();
    state.timerInterval = setInterval(() => {
      state.segundosRestantes--;
      actualizarRelojVisor();
      if (state.segundosRestantes <= 0) finalizarTestVisor();
    }, 1000);
  } else {
    badge.textContent = "Modo Estudio";
    badge.className = "px-3 py-1 rounded-full bg-scs-dark text-white text-xs font-bold";
    timerEl.classList.add("hidden");
    timerEl.classList.remove("inline-flex");
  }

  renderPreguntaVisor();
}

function actualizarRelojVisor() {
  const m = String(Math.floor(state.segundosRestantes / 60)).padStart(2, "0");
  const s = String(state.segundosRestantes % 60).padStart(2, "0");
  document.getElementById("fb-q-timer").textContent = `⏱️ ${m}:${s}`;
}

function renderPreguntaVisor() {
  const p = state.preguntasActivas[state.indice];
  const key = p.id ?? state.indice;
  const elegida = state.respuestas[key];
  const yaRespondida = elegida !== undefined;
  const esEstudio = state.modoActual === "estudio";

  const esReserva = state.preguntasActivas.length > 100 && state.indice >= 100;
  const subtituloOrigen = state.testActual?.esEspecial && p.testTitulo ? `${p.testTitulo}` : (state.testActual.titulo || state.testActual.id);
  document.getElementById("fb-q-topic").textContent = esReserva
    ? `${subtituloOrigen} · Pregunta de RESERVA ${state.indice - 99}`
    : subtituloOrigen;
  document.getElementById("fb-q-counter").textContent = esReserva
    ? `Reserva ${state.indice - 99} de ${state.preguntasActivas.length - 100}`
    : `Pregunta ${state.indice + 1} de ${state.preguntasActivas.length > 100 ? 100 : state.preguntasActivas.length}`;
  document.getElementById("fb-q-text").textContent = p.pregunta;

  const btnFav = document.getElementById("fb-btn-fav");
  if (btnFav) {
    const favKey = obtenerFavKeyPregunta(p, state.indice);
    const esFav = window.__estudioAPI?.esFavorita(favKey);
    if (esFav) {
      btnFav.className = "px-2.5 py-1.5 rounded-xl border border-amber-300 bg-amber-50 text-xs font-bold text-amber-800 transition-colors";
      btnFav.textContent = "⭐ Favorita";
    } else {
      btnFav.className = "px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-500 hover:bg-amber-50 transition-colors";
      btnFav.textContent = "☆ Favorita";
    }
  }

  const btnFlag = document.getElementById("fb-btn-flag");
  if (state.dudosas.has(key)) {
    btnFlag.className = "shrink-0 px-2.5 py-1.5 rounded-xl border border-amber-300 bg-amber-50 text-xs font-bold text-amber-800";
    btnFlag.textContent = "🚩 Marcada";
  } else {
    btnFlag.className = "shrink-0 px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-500 hover:bg-amber-50";
    btnFlag.textContent = "🚩 Dudosa";
  }

  // Navegador de bolitas (máx scroll horizontal si son 50 preguntas)
  document.getElementById("fb-q-dots").innerHTML = state.preguntasActivas
    .map((item, i) => {
      const k = item.id ?? i;
      const r = state.respuestas[k];
      let color = "bg-slate-200 text-slate-600";
      if (i === state.indice) {
        color = "bg-scs-dark text-white ring-2 ring-sky-200";
      } else if (state.dudosas.has(k)) {
        color = "bg-amber-400 text-white";
      } else if (r !== undefined) {
        color = esEstudio
          ? r === item.correcta
            ? "bg-free text-white"
            : "bg-red-500 text-white"
          : "bg-sky-500 text-white";
      }
      const etiquetaBolita = state.preguntasActivas.length > 100 && i >= 100 ? `R${i - 99}` : `${i + 1}`;
      return `<button type="button" data-jump="${i}" class="w-full aspect-square max-w-[26px] mx-auto rounded-full text-[10px] font-bold flex items-center justify-center transition-all ${color}">${etiquetaBolita}</button>`;
    })
    .join("");

  const letras = ["A", "B", "C", "D", "E"];
  document.getElementById("fb-q-options").innerHTML = p.opciones
    .map((texto, idx) => {
      let claseFila = "border-slate-200 bg-white hover:border-scs-dark hover:bg-scs-soft text-slate-800";
      let claseLetra = "bg-slate-100 text-slate-700";

      if (esEstudio && yaRespondida) {
        if (idx === p.correcta) {
          claseFila = "border-2 border-free bg-emerald-50/70 text-emerald-950 font-semibold";
          claseLetra = "bg-free text-white";
        } else if (idx === elegida) {
          claseFila = "border-2 border-red-400 bg-red-50/70 text-red-900 font-medium";
          claseLetra = "bg-red-500 text-white";
        } else {
          claseFila = "border-slate-100 bg-white text-slate-400 opacity-75";
        }
      } else if (!esEstudio && idx === elegida) {
        claseFila = "border-2 border-scs-dark bg-scs-light/70 text-scs-dark font-semibold";
        claseLetra = "bg-scs-dark text-white";
      }

      return `
        <button
          type="button"
          data-opt="${idx}"
          ${esEstudio && yaRespondida ? "disabled" : ""}
          class="w-full text-left p-3.5 sm:p-4 rounded-2xl border transition-all flex items-start gap-3.5 text-sm sm:text-base ${claseFila}"
        >
          <span class="w-7 h-7 rounded-lg font-extrabold text-xs flex items-center justify-center shrink-0 mt-0.5 ${claseLetra}">
            ${letras[idx] || idx + 1}
          </span>
          <span class="leading-snug">${texto}</span>
        </button>
      `;
    })
    .join("");

  const expEl = document.getElementById("fb-q-explanation");
  if (esEstudio && yaRespondida) {
    const acerto = elegida === p.correcta;
    expEl.classList.remove("hidden");
    expEl.className = acerto
      ? "mt-5 p-4 rounded-2xl text-xs sm:text-sm leading-relaxed border border-emerald-200 bg-emerald-50 text-emerald-950"
      : "mt-5 p-4 rounded-2xl text-xs sm:text-sm leading-relaxed border border-amber-200 bg-amber-50 text-amber-950";
    const textoExp = p.explicacion ? " " + p.explicacion : "";
    expEl.innerHTML = `<strong>${acerto ? "¡Correcto!" : "Respuesta incorrecta."}</strong>${textoExp}`;
  } else {
    expEl.classList.add("hidden");
  }

  const contestadas = Object.keys(state.respuestas).length;
  if (esEstudio) {
    const ok = state.preguntasActivas.filter((q, i) => state.respuestas[q.id ?? i] === q.correcta).length;
    document.getElementById("fb-q-live-status").textContent = `Aciertos actuales: ${ok} de ${contestadas}`;
  } else {
    document.getElementById("fb-q-live-status").textContent = `Respondidas: ${contestadas} de ${state.preguntasActivas.length}`;
  }

  const btnPrev = document.getElementById("fb-btn-prev");
  btnPrev.disabled = state.indice === 0;
  btnPrev.classList.toggle("opacity-40", state.indice === 0);
  document.getElementById("fb-btn-next").textContent =
    state.indice === state.preguntasActivas.length - 1 ? "Finalizar y corregir →" : "Siguiente →";
}

function finalizarTestVisor() {
  if (state.timerInterval) clearInterval(state.timerInterval);
  document.getElementById("fb-quiz-play-screen").classList.add("hidden");
  document.getElementById("fb-quiz-result-screen").classList.remove("hidden");

  const esOficial110 = state.preguntasActivas.length > 100;
  const titulares = esOficial110 ? state.preguntasActivas.slice(0, 100) : state.preguntasActivas;
  const reservas = esOficial110 ? state.preguntasActivas.slice(100) : [];

  let ok = 0, err = 0, blank = 0, okReserva = 0;
  const falladas = [];

  titulares.forEach((p, i) => {
    const r = state.respuestas[p.id ?? i];
    if (r === undefined) blank++;
    else if (r === p.correcta) ok++;
    else { err++; falladas.push(p); }
  });

  reservas.forEach((p, idx) => {
    const r = state.respuestas[p.id ?? (100 + idx)];
    if (r === p.correcta) okReserva++;
    else if (r !== undefined) falladas.push(p);
  });

  const nota = ((ok / titulares.length) * 10).toFixed(1);
  state.finalizado = true;
  if (state.cloudDraftTimeout) clearTimeout(state.cloudDraftTimeout);
  if (!state.esSubtest && state.testActual?.id && !state.testActual?.esEspecial) {
    window.__estudioAPI?.registrarResultadoTest(state.testActual.id, Number(nota));
  }

  document.getElementById("fb-res-nota").textContent = nota;
  document.getElementById("fb-res-ok").textContent = ok;
  document.getElementById("fb-res-err").textContent = err;
  document.getElementById("fb-res-blank").textContent = blank;
  document.getElementById("fb-res-titulo").textContent =
    esOficial110
      ? `Nota oficial sobre 100 titulares: ${nota} · (${okReserva}/${reservas.length} en reserva)`
      : ok === titulares.length
      ? "¡Pleno perfecto! 10/10"
      : Number(nota) >= 5
      ? "¡Test superado! Buen ritmo"
      : "Toca repasar estos conceptos";

  const btnFallos = document.getElementById("fb-btn-repasar-fallos");
  btnFallos.classList.toggle("hidden", falladas.length === 0);
  btnFallos.textContent = `🔁 Repasar solo mis ${falladas.length} fallo${falladas.length > 1 ? "s" : ""}`;
  btnFallos.onclick = () => empezarTestVisor("estudio", falladas);

  const letras = ["A", "B", "C", "D", "E"];
  document.getElementById("fb-res-review").innerHTML = state.preguntasActivas
    .map((p, i) => {
      const r = state.respuestas[p.id ?? i];
      const bien = r === p.correcta;
      const favKey = obtenerFavKeyPregunta(p, i);
      const esFav = window.__estudioAPI?.esFavorita(favKey);
      return `
        <div class="p-3.5 rounded-2xl border ${bien ? "border-emerald-200 bg-emerald-50/40" : "border-red-200 bg-red-50/40"} text-xs sm:text-sm space-y-1.5">
          <div class="flex items-start justify-between gap-2">
            <div class="font-bold text-slate-900">${i + 1}. ${p.pregunta}</div>
            <button
              type="button"
              data-review-fav="${i}"
              class="shrink-0 px-2 py-1 rounded-lg border text-[11px] font-bold transition-colors ${
                esFav
                  ? "border-amber-300 bg-amber-50 text-amber-800"
                  : "border-slate-200 bg-white text-slate-500 hover:bg-amber-50"
              }"
            >
              ${esFav ? "⭐ Favorita" : "☆ Favorita"}
            </button>
          </div>
          <div class="${bien ? "text-emerald-800" : "text-red-800"} font-semibold">
            ${bien ? "✓ Correcta: " : r === undefined ? "○ En blanco · Correcta: " : `✗ Marcaste ${letras[r]} · Correcta: `}
            ${letras[p.correcta]}) ${p.opciones[p.correcta] || ""}
          </div>
          ${p.explicacion ? `<p class="text-slate-600 text-xs">${p.explicacion}</p>` : ""}
        </div>
      `;
    })
    .join("");
}

// ==================== PANEL DE ADMINISTRADOR (SOLO ADMIN) ====================
async function cargarPanelAdmin() {
  if (!state.isAdmin) return;
  await Promise.all([cargarTablaAlumnos(), cargarListaTestsAdmin()]);
}

const PROCEDENCIAS_ADMIN = [
  "Privado",
  "SAE / USAE",
  "CCOO",
  "CSIF",
  "SEPCA",
  "Intersindical Canaria",
  "UGT",
  "Otro sindicato"
];

async function cargarTablaAlumnos() {
  const tbody = document.getElementById("admin-alumnos-tbody");
  const contador = document.getElementById("admin-alumnos-count");
  const resumenBox = document.getElementById("admin-procedencia-resumen");
  if (!tbody) return;

  tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-4 text-center text-slate-400">Cargando alumnos...</td></tr>`;
  try {
    const snap = await getDocs(collection(db, "alumnos"));
    const lista = [];
    snap.forEach((d) => lista.push({ id: d.id, ...d.data() }));
    // Mostrar primero los pendientes de Bizum 24h para gestionarlos de un vistazo
    lista.sort((a, b) => {
      const aPend = a.estadoPago === "pendiente_bizum_24h" ? 0 : 1;
      const bPend = b.estadoPago === "pendiente_bizum_24h" ? 0 : 1;
      if (aPend !== bPend) return aPend - bPend;
      return a.id.localeCompare(b.id);
    });

    const ahora = new Date();
    const activos = lista.filter((a) => a.activo && a.caduca && a.caduca.toDate() > ahora).length;
    if (contador) contador.textContent = activos;

    if (resumenBox) {
      if (lista.length === 0) {
        resumenBox.classList.add("hidden");
        resumenBox.classList.remove("flex");
      } else {
        const conteo = {};
        lista.forEach((a) => {
          const p = (a.procedencia || "Privado").trim();
          conteo[p] = (conteo[p] || 0) + 1;
        });
        resumenBox.innerHTML = Object.entries(conteo)
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => {
            const esSind = k !== "Privado";
            return `<span class="px-2.5 py-1 rounded-md font-bold ${esSind ? "bg-[#EBF5FF] text-[#286A9E] border border-[#BAE0FD]" : "bg-slate-100 text-slate-700 border border-slate-200"}">${k}: ${v}</span>`;
          })
          .join("");
        resumenBox.classList.remove("hidden");
        resumenBox.classList.add("flex");
      }
    }

    if (lista.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400">Todavía no hay solicitudes ni alumnos dados de alta.</td></tr>`;
      return;
    }

    tbody.innerHTML = lista
      .map((a) => {
        const caducaDate = a.caduca && a.caduca.toDate ? a.caduca.toDate() : null;
        const vencido = caducaDate ? caducaDate <= ahora : true;
        const esPendiente24h = a.estadoPago === "pendiente_bizum_24h";
        const nombreCompleto = [a.nombre, a.apellidos].filter(Boolean).join(" ");
        const procActual = (a.procedencia || "Privado").trim();
        const opcionesProc = PROCEDENCIAS_ADMIN.includes(procActual) ? PROCEDENCIAS_ADMIN : [procActual, ...PROCEDENCIAS_ADMIN];
        const selectProcHtml = `<select data-admin-procedencia="${a.id}" class="px-2 py-1 rounded-md border text-xs font-semibold ${procActual !== "Privado" ? "bg-[#EBF5FF] border-[#BAE0FD] text-[#286A9E]" : "bg-slate-50 border-slate-200 text-slate-700"}">${opcionesProc.map((opt) => `<option value="${opt}" ${opt === procActual ? "selected" : ""}>${opt}</option>`).join("")}</select>`;

        const estadoHtml = !a.activo
          ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600">Pausado</span>`
          : vencido
          ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-red-100 text-red-700">${esPendiente24h ? "24 h vencidas" : "Caducado"}</span>`
          : esPendiente24h
          ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-100 text-amber-900">⏳ Pendiente Bizum (24 h)</span>`
          : `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">✅ Anual pagado</span>`;

        const asuntoBizum = encodeURIComponent("Instrucciones pago Bizum (25 €) · Test Online TCAE SCS");
        const cuerpoBizum = encodeURIComponent(
          `Hola${a.nombre ? " " + a.nombre : ""},\n\nYa tienes activado tu acceso completo provisional de 24 horas en Test Online TCAE SCS (${a.id}).\n\nPara dejar activado tu acceso durante los 12 meses completos, puedes realizar el pago único de 25 € mediante Bizum al número: 689075773\nConcepto: Pon tu nombre y apellidos\n\nEn cuanto lo recibamos dejamos tu cuenta renovada por 1 año completo.\n¡Mucho ánimo con el estudio!`
        );
        const urlGmailRespuesta = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(a.id)}&su=${asuntoBizum}&body=${cuerpoBizum}`;

        const botonesExtra24h = esPendiente24h
          ? `<a href="${urlGmailRespuesta}" target="_blank" rel="noopener noreferrer" class="inline-block px-2.5 py-1 rounded-lg bg-scs-light text-scs-dark text-xs font-bold hover:bg-sky-100">✉️ Enviar nº Bizum</a>
             <button type="button" data-admin-confirmar-bizum="${a.id}" data-nombre="${(a.nombre || "").replace(/"/g, "&quot;")}" class="px-2.5 py-1 rounded-lg bg-free text-white text-xs font-bold hover:bg-emerald-600">✅ Confirmar 1 año</button>`
          : "";

        return `
          <tr class="${esPendiente24h && !vencido ? "bg-amber-50/40" : ""}">
            <td class="px-4 py-3">
              ${nombreCompleto ? `<div class="font-bold text-slate-900">${nombreCompleto}</div>` : ""}
              <div class="font-medium text-slate-600 text-xs">${a.id}</div>
            </td>
            <td class="px-4 py-3 whitespace-nowrap">${selectProcHtml}</td>
            <td class="px-4 py-3">${estadoHtml}</td>
            <td class="px-4 py-3 text-slate-500 whitespace-nowrap">${formatearFecha(a.caduca)}</td>
            <td class="px-4 py-3 text-right space-x-2 whitespace-nowrap">
              ${botonesExtra24h}
              <button type="button" data-admin-toggle="${a.id}" data-activo="${a.activo ? "1" : "0"}" class="text-xs font-semibold text-scs-dark hover:underline">
                ${a.activo ? "Pausar" : "Reactivar"}
              </button>
              <button type="button" data-admin-renovar="${a.id}" data-nombre="${(a.nombre || "").replace(/"/g, "&quot;")}" class="text-xs font-semibold text-emerald-700 hover:underline">+1 año</button>
              <button type="button" data-admin-borrar="${a.id}" class="text-xs font-semibold text-red-600 hover:underline">Borrar</button>
            </td>
          </tr>
        `;
      })
      .join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-4 text-center text-red-600">Error: ${err.message}</td></tr>`;
  }
}

async function cargarListaTestsAdmin() {
  const cont = document.getElementById("admin-tests-list");
  if (!cont) return;
  try {
    const snap = await getDocs(collection(db, "tests"));
    const lista = [];
    snap.forEach((d) => lista.push({ id: d.id, ...d.data() }));
    lista.sort((a, b) => a.id.localeCompare(b.id, "es", { numeric: true }));

    if (lista.length === 0) {
      cont.innerHTML = `<p class="text-xs text-slate-500">Aún no hay tests en Firestore. Pulsa <strong>"Cargar Tema 01 de ejemplo"</strong> para probarlo en 3 segundos o importa tu archivo JSON.</p>`;
      return;
    }

    cont.innerHTML = lista
      .map(
        (t) => `
        <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs">
          <div>
            <span class="font-bold text-slate-800">${t.id}</span>
            <span class="text-slate-500 ml-1">(${(t.preguntas || []).length} preg.)</span>
            ${t.gratis ? '<span class="ml-1.5 px-1.5 py-0.5 rounded bg-free text-white text-[10px] font-bold">GRATIS</span>' : ""}
          </div>
          <button type="button" data-admin-probar-test="${t.id}" class="font-semibold text-scs-dark hover:underline">Probar →</button>
        </div>
      `
      )
      .join("");
  } catch (err) {
    cont.innerHTML = `<p class="text-xs text-red-600">${err.message}</p>`;
  }
}

// ==================== EVENTOS DOM ====================
document.addEventListener("DOMContentLoaded", () => {
  // Login / Logout
  document.getElementById("fb-auth-btn")?.addEventListener("click", iniciarSesionGoogle);
  document.getElementById("fb-logout-btn")?.addEventListener("click", cerrarSesionGoogle);
  document.getElementById("fb-modal-btn-google")?.addEventListener("click", iniciarSesionGoogle);
  document.getElementById("fb-modal-btn-cerrar")?.addEventListener("click", cerrarModalBloqueo);

  // Visor de tests
  document.getElementById("fb-quiz-close")?.addEventListener("click", cerrarVisorTest);
  document.getElementById("fb-start-estudio")?.addEventListener("click", () => empezarTestVisor("estudio"));
  document.getElementById("fb-start-examen")?.addEventListener("click", () => empezarTestVisor("examen"));
  document.getElementById("fb-btn-resume")?.addEventListener("click", () => {
    const borrador = state.testActual?.id ? window.__estudioAPI?.obtenerBorrador(state.testActual.id) : null;
    if (borrador) {
      empezarTestVisor(borrador.modo || "estudio", null, borrador);
    } else {
      empezarTestVisor("estudio");
    }
  });
  document.getElementById("fb-discard-draft")?.addEventListener("click", () => {
    if (state.testActual?.id) {
      window.__estudioAPI?.borrarBorrador(state.testActual.id, true);
    }
    document.getElementById("fb-resume-box")?.classList.add("hidden");
    mostrarAviso("Borrador descartado.", "info");
  });

  // Guardar / quitar pregunta favorita durante el test
  document.getElementById("fb-btn-fav")?.addEventListener("click", () => {
    const p = state.preguntasActivas[state.indice];
    if (!p || !window.__estudioAPI) return;
    const favKey = obtenerFavKeyPregunta(p, state.indice);
    const guardada = window.__estudioAPI.toggleFavorita(favKey, {
      origenTestId: p.origenTestId || state.testActual?.id || "test",
      testTitulo: p.testTitulo || state.testActual?.titulo || state.testActual?.id || "",
      id: p.id ?? state.indice,
      pregunta: p.pregunta,
      opciones: p.opciones,
      correcta: p.correcta,
      explicacion: p.explicacion || ""
    });
    renderPreguntaVisor();
    mostrarAviso(guardada ? "⭐ Guardada en tus preguntas favoritas." : "Pregunta quitada de favoritas.", "info");
  });

  // Guardar / quitar pregunta favorita desde la revisión final de resultados
  document.getElementById("fb-res-review")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-review-fav]");
    if (!btn || !window.__estudioAPI) return;
    const idx = Number(btn.getAttribute("data-review-fav"));
    const p = state.preguntasActivas[idx];
    if (!p) return;
    const favKey = obtenerFavKeyPregunta(p, idx);
    const guardada = window.__estudioAPI.toggleFavorita(favKey, {
      origenTestId: p.origenTestId || state.testActual?.id || "test",
      testTitulo: p.testTitulo || state.testActual?.titulo || state.testActual?.id || "",
      id: p.id ?? idx,
      pregunta: p.pregunta,
      opciones: p.opciones,
      correcta: p.correcta,
      explicacion: p.explicacion || ""
    });
    btn.className = `shrink-0 px-2 py-1 rounded-lg border text-[11px] font-bold transition-colors ${
      guardada
        ? "border-amber-300 bg-amber-50 text-amber-800"
        : "border-slate-200 bg-white text-slate-500 hover:bg-amber-50"
    }`;
    btn.textContent = guardada ? "⭐ Favorita" : "☆ Favorita";
  });

  // Abrir cuestionario especial con todas las preguntas favoritas del alumno
  document.addEventListener("click", (e) => {
    const btnAbrirFavs = e.target.closest("[data-abrir-favoritas]");
    if (!btnAbrirFavs) return;
    const listaFavs = window.__estudioAPI?.listarFavoritas() || [];
    if (listaFavs.length === 0) {
      mostrarAviso("Aún no tienes preguntas favoritas. Pulsa '☆ Favorita' dentro de cualquier test para guardarlas aquí.", "info");
      return;
    }
    state.testActual = {
      id: "mis-favoritas",
      titulo: "⭐ Mis preguntas favoritas",
      esEspecial: true,
      gratis: true,
      preguntas: listaFavs.map((f, idx) => ({ ...f, id: idx + 1 }))
    };
    abrirSelectorModoVisor(state.testActual);
  });

  // Autoguardar al minimizar pestaña o bloquear pantalla en móvil
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      const overlay = document.getElementById("fb-quiz-overlay");
      if (overlay && !overlay.classList.contains("hidden")) {
        guardarBorradorEnCurso(true);
      }
    }
  });

  document.getElementById("fb-btn-flag")?.addEventListener("click", () => {
    const p = state.preguntasActivas[state.indice];
    const key = p.id ?? state.indice;
    state.dudosas.has(key) ? state.dudosas.delete(key) : state.dudosas.add(key);
    guardarBorradorEnCurso(false);
    renderPreguntaVisor();
  });
  document.getElementById("fb-btn-prev")?.addEventListener("click", () => {
    if (state.indice > 0) {
      state.indice--;
      guardarBorradorEnCurso(false);
      renderPreguntaVisor();
    }
  });
  document.getElementById("fb-btn-next")?.addEventListener("click", () => {
    if (state.indice < state.preguntasActivas.length - 1) {
      state.indice++;
      guardarBorradorEnCurso(false);
      renderPreguntaVisor();
    } else {
      finalizarTestVisor();
    }
  });
  document.getElementById("fb-btn-repetir")?.addEventListener("click", () => empezarTestVisor(state.modoActual));
  document.getElementById("fb-btn-volver")?.addEventListener("click", cerrarVisorTest);

  document.getElementById("fb-q-options")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-opt]");
    if (!btn) return;
    const p = state.preguntasActivas[state.indice];
    state.respuestas[p.id ?? state.indice] = Number(btn.getAttribute("data-opt"));
    guardarBorradorEnCurso(false);
    renderPreguntaVisor();
  });

  document.getElementById("fb-q-dots")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-jump]");
    if (!btn) return;
    state.indice = Number(btn.getAttribute("data-jump"));
    guardarBorradorEnCurso(false);
    renderPreguntaVisor();
  });

  // Formulario público de alta inmediata 48 horas (Nombre + Apellidos + Gmail)
  document.getElementById("form-alta-48h")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nombre = document.getElementById("alta-nombre")?.value.trim() || "";
    const apellidos = document.getElementById("alta-apellidos")?.value.trim() || "";
    const emailEscrito = (document.getElementById("alta-gmail")?.value.trim() || "").toLowerCase();

    if (!nombre || !apellidos) {
      mostrarAviso("Por favor, escribe tu nombre y apellidos.", "error");
      return;
    }

    const btn = document.getElementById("btn-submit-alta-48h");
    if (btn) { btn.disabled = true; btn.textContent = "Verificando cuenta de Google..."; }

    try {
      // Si no ha iniciado sesión con Google (o inició con otra cuenta distinta a la escrita), autenticar con Google
      if (!state.user || (emailEscrito && state.user.email.toLowerCase() !== emailEscrito)) {
        googleProvider.setCustomParameters(
          emailEscrito ? { prompt: "select_account", login_hint: emailEscrito } : { prompt: "select_account" }
        );
        const cred = await signInWithPopup(auth, googleProvider);
        state.user = cred.user;
      }

      const emailReal = state.user.email.toLowerCase();
      if (emailReal === ADMIN_EMAIL.toLowerCase()) {
        await verificarEstadoAlumno(state.user);
        actualizarUIAuth();
        mostrarAviso("Has elegido la cuenta de Administrador. Para probar como alumno, selecciona otro Gmail en la ventana de Google.", "error");
        return;
      }

      const refAlumno = doc(db, "alumnos", emailReal);
      const existente = await getDoc(refAlumno);

      if (existente.exists()) {
        await verificarEstadoAlumno(state.user);
        actualizarUIAuth();
        if (state.alumnoActivo) {
          mostrarAviso("¡Tu cuenta ya tiene el acceso activado!", "ok");
        } else {
          mostrarAviso("¡Hola! Tu prueba gratuita de 24 h ya finalizó al quedar pendiente el pago de 25 €. Revisa el correo con las instrucciones de Bizum o escríbenos a tcaetestonline@gmail.com.", "error");
        }
        return;
      }

      const caduca24h = new Date(Date.now() + 24 * 60 * 60 * 1000);
      await setDoc(refAlumno, {
        nombre,
        apellidos,
        email: emailReal,
        activo: true,
        estadoPago: "pendiente_bizum_24h",
        creadoEl: serverTimestamp(),
        caduca: Timestamp.fromDate(caduca24h)
      });

      // Enviar aviso inmediato a tcaetestonline@gmail.com + Bizum al alumno + programar recordatorio 2h antes y caducidad 24h
      if (btn) btn.textContent = "Enviando instrucciones a tu correo...";
      await llamarScriptCorreo({
        accion: "alta_24h",
        nombre,
        apellidos,
        email: emailReal,
        caduca: caduca24h.toLocaleString("es-ES"),
        caducaMs: caduca24h.getTime()
      });

      await verificarEstadoAlumno(state.user);
      actualizarUIAuth();
      mostrarAviso("¡Acceso activado 24 h! Te acabamos de enviar al correo las instrucciones de Bizum.", "ok");
    } catch (err) {
      console.error(err);
      if (err.code === "permission-denied") {
        mostrarAviso("Falta publicar las nuevas reglas de Firestore (alumnos create 24h) en Firebase Console.", "error");
      } else if (err.code !== "auth/popup-closed-by-user") {
        mostrarAviso("No se pudo activar el acceso: " + err.message, "error");
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "⚡ Activar mi acceso ahora (24 h)"; }
    }
  });

  // Panel Admin: añadir alumno 1 año
  document.getElementById("admin-form-alumno")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("admin-email-input");
    const procInput = document.getElementById("admin-procedencia-input");
    const email = input.value.trim().toLowerCase();
    const procedencia = (procInput?.value || "Privado").trim();
    if (!email) return;
    const unAno = new Date();
    unAno.setFullYear(unAno.getFullYear() + 1);

    try {
      await setDoc(doc(db, "alumnos", email), {
        email,
        activo: true,
        estadoPago: "pagado_anual",
        procedencia,
        creadoEl: serverTimestamp(),
        caduca: Timestamp.fromDate(unAno)
      }, { merge: true });
      input.value = "";
      llamarScriptCorreo({
        accion: "confirmar_anual",
        email,
        caducaAnual: formatearFecha(unAno)
      });
      mostrarAviso(`Acceso activado para ${email} (${procedencia}) durante 1 año.`, "ok");
      cargarTablaAlumnos();
    } catch (err) {
      mostrarAviso("Error al activar alumno: " + err.message, "error");
    }
  });

  // Panel Admin: cambiar procedencia en 1 clic directamente desde la tabla
  document.getElementById("admin-alumnos-tbody")?.addEventListener("change", async (e) => {
    const sel = e.target.closest("[data-admin-procedencia]");
    if (!sel) return;
    const email = sel.getAttribute("data-admin-procedencia");
    const procedencia = sel.value;
    try {
      await setDoc(doc(db, "alumnos", email), { procedencia }, { merge: true });
      mostrarAviso(`Procedencia de ${email} guardada: ${procedencia}.`, "ok");
      cargarTablaAlumnos();
    } catch (err) {
      mostrarAviso("Error al guardar procedencia: " + err.message, "error");
    }
  });

  // Panel Admin: acciones sobre alumnos
  document.getElementById("admin-alumnos-tbody")?.addEventListener("click", async (e) => {
    const btnConfirmar = e.target.closest("[data-admin-confirmar-bizum]");
    if (btnConfirmar) {
      const email = btnConfirmar.getAttribute("data-admin-confirmar-bizum");
      const nombre = btnConfirmar.getAttribute("data-nombre") || "";
      const unAno = new Date();
      unAno.setFullYear(unAno.getFullYear() + 1);
      await setDoc(doc(db, "alumnos", email), {
        activo: true,
        estadoPago: "pagado_anual",
        caduca: Timestamp.fromDate(unAno),
        confirmadoEl: serverTimestamp()
      }, { merge: true });
      llamarScriptCorreo({
        accion: "confirmar_anual",
        email,
        nombre,
        caducaAnual: formatearFecha(unAno)
      });
      mostrarAviso(`¡Bizum confirmado! ${email} tiene 1 año activo y ha recibido su correo de confirmación.`, "ok");
      cargarTablaAlumnos();
      return;
    }

    const btnToggle = e.target.closest("[data-admin-toggle]");
    if (btnToggle) {
      const email = btnToggle.getAttribute("data-admin-toggle");
      const activoActual = btnToggle.getAttribute("data-activo") === "1";
      await setDoc(doc(db, "alumnos", email), { activo: !activoActual }, { merge: true });
      mostrarAviso(`${email} ${activoActual ? "pausado" : "reactivado"}.`, "ok");
      cargarTablaAlumnos();
      return;
    }

    const btnRenovar = e.target.closest("[data-admin-renovar]");
    if (btnRenovar) {
      const email = btnRenovar.getAttribute("data-admin-renovar");
      const nombre = btnRenovar.getAttribute("data-nombre") || "";
      const unAno = new Date();
      unAno.setFullYear(unAno.getFullYear() + 1);
      await setDoc(doc(db, "alumnos", email), {
        activo: true,
        estadoPago: "pagado_anual",
        caduca: Timestamp.fromDate(unAno)
      }, { merge: true });
      llamarScriptCorreo({
        accion: "confirmar_anual",
        email,
        nombre,
        caducaAnual: formatearFecha(unAno)
      });
      mostrarAviso(`Renovado 1 año para ${email} y enviado correo de confirmación.`, "ok");
      cargarTablaAlumnos();
      return;
    }

    const btnBorrar = e.target.closest("[data-admin-borrar]");
    if (btnBorrar) {
      const email = btnBorrar.getAttribute("data-admin-borrar");
      if (!confirm(`¿Eliminar el acceso de ${email}?`)) return;
      await deleteDoc(doc(db, "alumnos", email));
      llamarScriptCorreo({
        accion: "cancelar_avisos_24h",
        email
      });
      mostrarAviso(`Alumno ${email} eliminado.`, "info");
      cargarTablaAlumnos();
    }
  });

  // Panel Admin: cargar Tema 01 de ejemplo en 1 clic
  document.getElementById("admin-btn-cargar-ejemplo")?.addEventListener("click", async () => {
    try {
      await setDoc(doc(db, "tests", "tema-01"), {
        ...TEMA_01_EJEMPLO,
        actualizadoEl: serverTimestamp()
      });
      mostrarAviso("¡Tema 01 de ejemplo cargado en Firestore! Ya puedes probarlo.", "ok");
      cargarListaTestsAdmin();
    } catch (err) {
      mostrarAviso("Error al subir ejemplo: " + err.message, "error");
    }
  });

  // Panel Admin: subir banco oficial de 400 preguntas de Legislación SCS (8 bloques de 50 preg. + banco completo)
  document.getElementById("admin-btn-subir-legislacion")?.addEventListener("click", async () => {
    const btn = document.getElementById("admin-btn-subir-legislacion");
    try {
      if (btn) { btn.disabled = true; btn.textContent = "Subiendo 8 bloques..."; }
      const resp = await fetch("firebase/banco-legislacion-scs.json");
      if (!resp.ok) throw new Error("No se encontró firebase/banco-legislacion-scs.json");
      const data = await resp.json();
      const todas = data.preguntas || [];
      const bloques = data.bloques || [];

      // 1. Subir cada uno de los 8 bloques individuales (50 preguntas por ley)
      for (const b of bloques) {
        const pregBloque = todas
          .filter((p) => p.bloque === b.id)
          .map((p, idx) => ({
            id: idx + 1,
            pregunta: p.pregunta,
            opciones: p.opciones,
            correcta: p.correcta,
            explicacion: p.explicacion || ""
          }));

        await setDoc(doc(db, "tests", `leg-${b.id}`), {
          id: `leg-${b.id}`,
          titulo: `Legislación · ${b.nombre}`,
          descripcion: `Cuestionario de ${pregBloque.length} preguntas oficiales sobre ${b.nombre} con explicación del BOE.`,
          gratis: false,
          totalPreguntas: pregBloque.length,
          preguntas: pregBloque,
          actualizadoEl: serverTimestamp()
        });
      }

      // 2. Subir también el banco unificado de 400 preguntas para el generador de simulacros
      await setDoc(doc(db, "tests", "legislacion-oficial"), {
        id: "legislacion-oficial",
        titulo: "Banco Oficial de Legislación SCS (400 preguntas)",
        descripcion: data.descripcion || "400 preguntas oficiales de Legislación SCS.",
        gratis: false,
        totalPreguntas: todas.length,
        preguntas: todas,
        actualizadoEl: serverTimestamp()
      });

      mostrarAviso(`¡Subidos los 8 bloques de Legislación (${todas.length} preguntas) a Firestore!`, "ok");
      cargarListaTestsAdmin();
    } catch (err) {
      mostrarAviso("Error al subir legislación: " + err.message, "error");
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "⚖️ Subir 400 preg. de Legislación SCS"; }
    }
  });

  // Panel Admin: generar Simulacro Oficial (100 preguntas + 10 de reserva mezclando Legislación + TCAE)
  document.getElementById("admin-form-generar-simulacro")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const numSim = String(document.getElementById("admin-sim-num").value).padStart(2, "0");
    const numLeg = Math.max(0, Math.min(60, Number(document.getElementById("admin-sim-leg").value) || 20));
    const simId = `simulacro-${numSim}`;

    try {
      mostrarAviso(`Generando ${simId} (100 + 10 reserva)...`, "info");
      const snap = await getDocs(collection(db, "tests"));
      const poolLeg = [];
      const poolTcae = [];

      snap.forEach((d) => {
        const t = d.data();
        if (!Array.isArray(t.preguntas)) return;
        if (d.id === "legislacion-oficial" || d.id.includes("legislacion")) {
          t.preguntas.forEach((p) => poolLeg.push({ ...p, bloque: "Legislación" }));
        } else if (d.id.startsWith("tema-")) {
          t.preguntas.forEach((p) => poolTcae.push({ ...p, bloque: t.titulo || d.id }));
        }
      });

      const barajar = (arr) => [...arr].sort(() => Math.random() - 0.5);
      const legMix = barajar(poolLeg);
      const tcaeMix = barajar(poolTcae);

      const seleccionTitulares = [
        ...legMix.slice(0, numLeg),
        ...tcaeMix.slice(0, Math.max(0, 100 - numLeg))
      ];
      // Si aún faltan preguntas de TCAE (porque aún no se han subido todos los temas), completar con lo disponible
      const sobrantesLeg = legMix.slice(numLeg);
      const sobrantesTcae = tcaeMix.slice(Math.max(0, 100 - numLeg));
      const seleccionReserva = [
        ...sobrantesLeg.slice(0, 2),
        ...sobrantesTcae.slice(0, 8)
      ];

      const combinadas = [...seleccionTitulares, ...seleccionReserva].map((p, idx) => ({
        id: idx + 1,
        pregunta: p.pregunta,
        opciones: p.opciones,
        correcta: p.correcta,
        explicacion: p.explicacion || "",
        esReserva: idx >= 100
      }));

      if (combinadas.length === 0) {
        mostrarAviso("Primero sube el bloque de Legislación y tus Temas JSON a Firestore.", "error");
        return;
      }

      await setDoc(doc(db, "tests", simId), {
        id: simId,
        titulo: `Simulacro ${Number(numSim)} · Convocatoria Oficial (${seleccionTitulares.length} + ${seleccionReserva.length} reserva)`,
        descripcion: `Incluye preguntas de Legislación y temario específico TCAE según estructura oficial de examen.`,
        gratis: numSim === "01",
        esSimulacroOficial: combinadas.length >= 110,
        totalPreguntas: combinadas.length,
        preguntas: combinadas,
        actualizadoEl: serverTimestamp()
      });

      mostrarAviso(
        combinadas.length === 110
          ? `¡${simId} generado con 100 titulares + 10 reserva!`
          : `${simId} guardado con ${combinadas.length} preguntas disponibles (sube más temas JSON para llegar a 110).`,
        "ok"
      );
      cargarListaTestsAdmin();
    } catch (err) {
      mostrarAviso("Error al generar simulacro: " + err.message, "error");
    }
  });

  // Panel Admin: importar JSON generado por exportar-forms-a-json.gs
  document.getElementById("admin-json-file")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const texto = await file.text();
      const parsed = JSON.parse(texto);
      const tests = Array.isArray(parsed) ? parsed : parsed.tests;
      if (!Array.isArray(tests) || tests.length === 0) {
        mostrarAviso("El archivo JSON no contiene una lista válida de tests.", "error");
        return;
      }
      state.jsonPendiente = tests;
      const btnSubir = document.getElementById("admin-btn-subir-json");
      btnSubir.textContent = `Subir ${tests.length} tests a Firestore`;
      btnSubir.classList.remove("hidden");
      mostrarAviso(`Listo para subir ${tests.length} tests del archivo JSON.`, "info");
    } catch (err) {
      mostrarAviso("Archivo JSON inválido: " + err.message, "error");
    }
  });

  document.getElementById("admin-btn-subir-json")?.addEventListener("click", async () => {
    if (!state.jsonPendiente) return;
    const btn = document.getElementById("admin-btn-subir-json");
    btn.disabled = true;
    let subidos = 0;
    try {
      for (const t of state.jsonPendiente) {
        await setDoc(doc(db, "tests", t.id), {
          ...t,
          actualizadoEl: serverTimestamp()
        });
        subidos++;
        btn.textContent = `Subiendo ${subidos}/${state.jsonPendiente.length}...`;
      }
      mostrarAviso(`¡${subidos} tests subidos a Firestore correctamente!`, "ok");
      state.jsonPendiente = null;
      btn.classList.add("hidden");
      cargarListaTestsAdmin();
    } catch (err) {
      mostrarAviso("Error al subir JSON: " + err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("admin-tests-list")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-admin-probar-test]");
    if (!btn) return;
    const id = btn.getAttribute("data-admin-probar-test");
    window.abrirTestFirebase(id, id, null);
  });
});

// Cargar bloque ligero de Últimas Novedades TCAE SCS (1 lectura pública en segundo plano)
async function cargarNoticiasPublicas() {
  const bloque = document.getElementById("bloque-noticias-scs");
  const lista = document.getElementById("lista-noticias-scs");
  if (!bloque || !lista) return;
  try {
    const snap = await getDoc(doc(db, "publico", "noticias"));
    if (!snap.exists()) return;
    const raw = snap.data()?.itemsJson || "[]";
    const items = typeof raw === "string" ? JSON.parse(raw) : Array.isArray(raw) ? raw : [];
    if (!items.length) return;
    const esc = (s) => String(s || "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
    lista.innerHTML = items.slice(0, 4).map((n) => {
      const linkSeguro = n.enlace && /^https?:\/\//i.test(n.enlace) ? esc(n.enlace) : "";
      return `
        <div class="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-50/70 transition-colors">
          <div class="min-w-0 space-y-0.5">
            <div class="flex flex-wrap items-center gap-2">
              ${n.fecha ? `<span class="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-[#EBF5FF] text-[#286A9E] shrink-0">${esc(n.fecha)}</span>` : ""}
              <h3 class="font-bold text-sm text-slate-900">${esc(n.titulo)}</h3>
            </div>
            ${n.resumen ? `<p class="text-xs text-slate-600 leading-relaxed">${esc(n.resumen)}</p>` : ""}
          </div>
          ${linkSeguro ? `<a href="${linkSeguro}" target="_blank" rel="noopener noreferrer" class="shrink-0 inline-flex items-center px-3 py-1.5 rounded-lg bg-[#EBF5FF] hover:bg-[#DCEEFF] text-[#286A9E] text-xs font-bold transition-colors">Leer más ↗</a>` : ""}
        </div>
      `;
    }).join("");
    bloque.classList.remove("hidden");
  } catch (err) {
    console.warn("Noticias públicas no disponibles aún:", err.code || err.message);
  }
}
cargarNoticiasPublicas();

// Escuchar cambios de sesión en tiempo real
onAuthStateChanged(auth, async (user) => {
  state.user = user;
  await verificarEstadoAlumno(user);
  actualizarUIAuth();
  if (user) {
    cargarProgresoNube();
    if (state.isAdmin) cargarPanelAdmin();
  }
});
