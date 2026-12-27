// === app.js ===

// === FUNCIÓN PARA OBTENER FECHA LOCAL ===
function getLocalDate(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// ========== UTILIDADES ==========

const MAX_SUGGESTIONS = 20;

// Declarados aqui, antes de cualquier inicializacion que pueda fallar: un error en
// `const driver = ...` dejaba estos binding en TDZ y rompia funciones sin relacion.
let lastId = Date.now();
let toastTimer = null;
let lastUndo = null;

/** Marcador de icono del sprite SVG, listo para innerHTML. */
function icon(name, extraClass) {
  const safe = /^[-a-z0-9]+$/i.test(String(name || '')) ? name : 'tag';
  return '<svg class="icon ' + (extraClass || '') + '" aria-hidden="true" focusable="false">' +
    '<use href="#i-' + safe + '"/></svg>';
}
 /**
 * Categoría segura: nunca devuelve undefined.
 * Los datos importados o de versiones antiguas pueden traer una categoría que ya
 * no existe, y desreferenciar `categories[clave].icon` rompía el render entero.
 */
function getCategory(key) {
  return categories[key] || categories[FALLBACK_CATEGORY];
}

/**
 * Parseo de dinero tolerante a la configuración regional.
 * Acepta "1.20", "1,20", "$1,20", "1.234,56" y bloquea negativos/NaN -> 0.
 * Nota: en <input type="number"> el navegador rechaza la coma y devuelve "",
 * lo que antes guardaba 0 en silencio. Por eso los campos de precio usan
 * type="text" inputmode="decimal" (ver index.html).
 */
function parseMoney(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : 0;
  let s = String(value == null ? '' : value).replace(/[^\d,.-]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(s);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** Cantidad entera >= 1. */
function parseQty(value) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

/** Formatea una fecha YYYY-MM-DD en largo, en español y sin desfase de zona horaria. */
function formatDateLong(dateStr) {
  if (!isValidDate(dateStr)) return dateStr;
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('es-ES', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
  });
}

/** JSON.parse que no revienta la app. Devuelve `fallback` si el payload está corrupto. */
function safeParse(raw, fallback) {
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.error('JSON corrupto en localStorage:', err);
    return fallback;
  }
}

/** Normaliza un producto de cualquier origen (estado, backup importado, lista vieja). */
function normalizeProduct(p) {
  if (!p || typeof p !== 'object') return null;
  const name = String(p.name == null ? '' : p.name).trim();
  if (!name) return null;
  const id = Number(p.id);
  const photoId = p.photoId == null ? '' : String(p.photoId).trim();
  return {
    id: Number.isFinite(id) && id > 0 ? id : Date.now() + Math.floor(Math.random() * 1000),
    name: name.slice(0, 120),
    price: parseMoney(p.price),
    quantity: parseQty(p.quantity),
    category: normalizeCategory(p.category),
    bought: Boolean(p.bought),
    photoId: photoId ? photoId.slice(0, 80) : null
  };
}

function normalizeProducts(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.map(normalizeProduct).filter(Boolean).filter(p => {
    if (seen.has(p.id)) p.id = Date.now() + Math.floor(Math.random() * 1000);
    seen.add(p.id);
    return true;
  });
}

function normalizeSuggestion(s, index = 0) {
  if (!s || typeof s !== 'object') return null;
  const name = String(s.name == null ? '' : s.name).trim();
  if (!name) return null;
  return {
    name: name.slice(0, 60),
    price: parseMoney(s.price),
    category: normalizeCategory(s.category)
  };
}

function normalizeSuggestions(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.map(normalizeSuggestion).filter(Boolean).filter(s => {
    const k = s.name.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, MAX_SUGGESTIONS);
}

/** Normaliza el objeto de presupuestos por categoría (presupuestos = {} -> solo claves válidas). */
function normalizeBudgets(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  Object.keys(categories).forEach((cat) => {
    const v = parseMoney(raw[cat]);
    if (v > 0) out[cat] = v;
  });
  return out;
}


// Estado
let state = {
  products: [],
  budget: 0,
  budgets: {},          // límites por categoría: { alimentos, bebidas, limpieza, otros }
  categories: [],       // definiciones gestionables por el usuario
  date: getLocalDate(),
  supermarketMode: false,
  suggestions: []
};

// Claves de lista: solo las que llevan una fecha embebida. Cualquier otra clave
// `compralist_*` es una preferencia (dark, onboarding, tour, suggestions) y nunca
// debe borrarse por limpieza de fechas.
const LIST_KEY_RE = /^compralist_(\d{4}-\d{2}-\d{2})$/;
const CORRUPT_PREFIX = 'compralist_corrupt_';

// Long press
let longPressTimer;
let isLongPress = false;
const LONG_PRESS_DURATION = 600;

// ========== CATEGORÍAS (gestionables por el usuario) ==========
// 'otros' es la categoría de reserva: no se puede borrar ni renombrar porque
// getCategory() y normalizeCategory() dependen de ella como fallback seguro.
const FALLBACK_CATEGORY = 'otros';

// Iconos disponibles para el selector de categorías. Cada id debe existir como
// <symbol id="i-..."> en el sprite de index.html: icon() cae a 'tag' en
// silencio ante un nombre desconocido, así que un id mal escrito no da error.
const CATEGORY_ICONS = [
  'cart', 'bag', 'box', 'food', 'drink', 'clean', 'pantry', 'frozen',
  'bakery', 'meat', 'baby', 'tag', 'star', 'target',
  'fruta', 'platano', 'naranja', 'uva', 'fresa', 'sandia', 'limon', 'cereza',
  'tomate', 'zanahoria', 'papa', 'cebolla', 'ajo', 'pimiento', 'champinon',
  'brocoli', 'maiz', 'aguacate', 'coco', 'ensalada', 'pollo', 'huevo', 'queso',
  'mantequilla', 'pan', 'cruasan', 'pastel', 'galle', 'chocolate', 'caramelo',
  'palomitas', 'papas', 'hamburguesa', 'hotdog', 'pizza', 'sandwich', 'taco',
  'sushi', 'helado', 'donut', 'ensaladilla', 'sopa', 'arroz', 'pasta', 'cereal',
  'bote', 'aceite', 'miel', 'mermelada', 'lata', 'frasco', 'carne', 'cerdo',
  'cordero', 'chorizo', 'jamon', 'bacon', 'pescado', 'gamba', 'cangrejo',
  'langostino', 'mejillon', 'pulpo', 'vieira', 'agua', 'refresco', 'zumo',
  'cafe', 'te', 'cerveza', 'vino', 'licor', 'energia', 'leche', 'botella',
  'vaso', 'termo', 'jabon', 'detergente', 'lejia', 'esponja', 'cepillo',
  'fregona', 'cubo', 'guantes', 'pulverizador', 'papel', 'servilleta',
  'bolsa-basura', 'reciclar', 'eco', 'champu', 'dientes', 'pasta-dientes',
  'desodorante', 'perfume', 'crema', 'maquinilla', 'espejo', 'peine', 'gafas',
  'panuelos',
  'camiseta', 'pantalon', 'falda', 'vestido', 'abrigo', 'zapato', 'bota',
  'sombrero', 'calcetines', 'bufanda', 'reloj', 'mochila', 'percha',
  'paraguas', 'bolsa', 'frigorifico', 'horno', 'microondas', 'tostadora',
  'licuadora', 'lavavajillas', 'lavadora', 'aspiradora', 'plancha',
  'television', 'mando', 'portatil', 'movil', 'tableta', 'bombilla',
  'enchufe', 'pila', 'cable', 'caja-herramientas', 'martillo', 'destornillador',
  'silla', 'mesa', 'sofa', 'cama', 'lampara', 'planta', 'vela', 'llave',
  'cerradura', 'perro', 'gato', 'pajaro', 'comida-mascota', 'hueso',
  'cuenco', 'biberon', 'panal', 'chupete', 'cochecito', 'juguete', 'pelota',
  'ticket', 'etiqueta-precio', 'codigo-barras', 'balanza', 'billete', 'monedas',
  'tarjeta', 'factura', 'regalo', 'reloj-arena', 'mapa', 'ubicacion',
  'camion', 'coche', 'bicicleta', 'bus', 'tren', 'avion', 'wifi', 'nube',
  'campana', 'altavoz', 'filtro', 'ordenar', 'lupa', 'cuadricula', 'libro',
  'periodico', 'telefono'
];

// Paleta propia de categorias. El hex se guarda en localStorage (compatibilidad)
// y se pinta mediante var(--cat-*) para que claro y oscuro compartan contraste.
const CATEGORY_PALETTE = [
  { hex: '#0f766e', token: 'cat-teal' },
  { hex: '#0e7490', token: 'cat-cyan' },
  { hex: '#1d4ed8', token: 'cat-blue' },
  { hex: '#4338ca', token: 'cat-indigo' },
  { hex: '#6d28d9', token: 'cat-violet' },
  { hex: '#a21caf', token: 'cat-fuchsia' },
  { hex: '#be185d', token: 'cat-pink' },
  { hex: '#15803d', token: 'cat-green' },
  { hex: '#4d7c0f', token: 'cat-lime' },
  { hex: '#92400e', token: 'cat-amber' },
  { hex: '#475569', token: 'cat-slate' },
  { hex: '#78350f', token: 'cat-brown' }
];
const CATEGORY_COLORS = CATEGORY_PALETTE.map((p) => p.hex);

const OLD_COLOR_MAP = {
  '#ef4444': '#0f766e', '#f97316': '#78350f', '#f59e0b': '#92400e',
  '#eab308': '#4d7c0f', '#84cc16': '#4d7c0f', '#10b981': '#0f766e',
  '#14b8a6': '#0f766e', '#06b6d4': '#0e7490', '#3b82f6': '#1d4ed8',
  '#6366f1': '#4338ca', '#8b5cf6': '#6d28d9', '#ec4899': '#be185d'
};

const DEFAULT_CATEGORIES = [
  { id: 'alimentos', label: 'Alimentos', color: '#0f766e', icon: 'food' },
  { id: 'bebidas', label: 'Bebidas', color: '#1d4ed8', icon: 'drink' },
  { id: 'limpieza', label: 'Limpieza', color: '#6d28d9', icon: 'clean' },
  { id: 'otros', label: 'Otros', color: '#475569', icon: 'box' }
];

/** Normaliza colores antiguos o escritos a mano hacia la paleta nueva. */
function migrateCategoryColor(color, id) {
  const c = String(color || '').toLowerCase();
  if (id === 'alimentos' && c === '#ef4444') return '#0f766e';
  if (id === 'bebidas' && c === '#3b82f6') return '#1d4ed8';
  if (id === 'limpieza' && c === '#10b981') return '#6d28d9';
  if (id === 'otros' && c === '#f59e0b') return '#475569';
  return OLD_COLOR_MAP[c] || c;
}

/** Devuelve el color CSS del token si pertenece a la paleta; si no, el valor tal cual. */
function categoryColorCss(color) {
  const c = String(color || '').toLowerCase();
  const found = CATEGORY_PALETTE.find((p) => p.hex === c);
  return found ? 'var(--' + found.token + ')' : color;
}

/** Convierte el guardado de una categoria en CSS seguro para claro/oscuro. */
function catStyleColor(cat) {
  return categoryColorCss(cat && cat.color);
}

// Lookup vivo por id. Se reconstruye con syncCategories(); todas las llamadas
// existentes (categories[id].color, categories[id].label...) siguen igual.
let categories = {};

/** Normaliza una definición de categoría venga de donde venga. */
function normalizeCategoryDef(def) {
  if (!def || typeof def !== 'object') return null;
  const id = String(def.id == null ? '' : def.id).trim().slice(0, 24);
  const label = String(def.label == null ? id : def.label).trim().slice(0, 24);
  if (!id || !label) return null;
  const rawColor = /^#[0-9a-fA-F]{6}$/.test(String(def.color)) ? String(def.color).toLowerCase() : '#475569';
  const color = migrateCategoryColor(rawColor, id);
  const iconName = CATEGORY_ICONS.includes(def.icon) ? def.icon : 'tag';
  return { id, label, color, icon: iconName };
}

/** Reconstruye el lookup 'categories' desde state.categories. */
function syncCategories() {
  categories = {};
  (state.categories || []).forEach((def) => {
    if (def && def.id) categories[def.id] = def;
  });
  if (!categories[FALLBACK_CATEGORY]) {
    categories[FALLBACK_CATEGORY] = Object.assign({}, DEFAULT_CATEGORIES[3]);
  }
  renderCategorySelects();
  renderCategoryBudgetFields();
}

/** Devuelve un id de categoría válido, o el de reserva. */
function normalizeCategory(id) {
  return categories[id] ? id : FALLBACK_CATEGORY;
}

/** Genera un id único y legible a partir de la etiqueta. */
function slugifyCategory(label, taken) {
  const base = String(label).toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'cat';
  let id = base;
  let n = 2;
  while (taken.has(id) || id === FALLBACK_CATEGORY) { id = base + '-' + n; n++; }
  return id;
}

function loadCategories() {
  const raw = safeParse(localStorage.getItem('compralist_categories'), null);
  const seen = new Set();
  const list = [];

  if (Array.isArray(raw)) {
    raw.forEach((def) => {
      const clean = normalizeCategoryDef(def);
      if (!clean || seen.has(clean.id)) return;
      seen.add(clean.id);
      list.push(clean);
    });
  }

  // Las categorías por defecto que falten se añaden al final.
  DEFAULT_CATEGORIES.forEach((def) => {
    if (seen.has(def.id)) return;
    seen.add(def.id);
    list.push(Object.assign({}, def));
  });

  // La de reserva SIEMPRE existe, y siempre al final: así el valor por defecto del
  // <select> sigue siendo la primera categoría real (Alimentos), como antes de que
  // las categorías fueran gestionables.
  const fallbackIndex = list.findIndex((c) => c.id === FALLBACK_CATEGORY);
  if (fallbackIndex === -1) {
    list.push(Object.assign({}, DEFAULT_CATEGORIES[3]));
  } else {
    moveFallbackToEnd(list);
  }

  state.categories = list;
  localStorage.setItem('compralist_categories', JSON.stringify(list));
  syncCategories();
}

/**
 * Deja la categoría de reserva siempre al final de la lista.
 *
 * La usan TANTO loadCategories() COMO saveCategories(): si solo la carga la
 * fijara, crear una categoría nueva la añadiría detrás de "otros" y se guardaría
 * así, dejando el orden mal hasta el siguiente arranque. Eso hace que la UI se
 * contradiga: "otros" aparece en medio y sus flechas están desactivadas
 * precisamente porque "el almacenamiento lo revierte" (ver renderCategoriesManager).
 */
function moveFallbackToEnd(list) {
  const i = list.findIndex((c) => c.id === FALLBACK_CATEGORY);
  if (i !== -1 && i !== list.length - 1) {
    const [fallback] = list.splice(i, 1);
    list.push(fallback);
  }
  return list;
}

function saveCategories() {
  moveFallbackToEnd(state.categories);
  localStorage.setItem('compralist_categories', JSON.stringify(state.categories));
  syncCategories();
}

const defaultSuggestions = [
  { name: 'Leche', price: 1.20, category: 'alimentos' },
  { name: 'Huevos', price: 3.50, category: 'alimentos' },
  { name: 'Pan', price: 1.80, category: 'alimentos' },
  { name: 'Arroz', price: 2.30, category: 'alimentos' },
  { name: 'Azúcar', price: 1.90, category: 'alimentos' },
  { name: 'Café', price: 5.00, category: 'alimentos' },
  { name: 'Aceite', price: 3.20, category: 'alimentos' },
  { name: 'Pasta', price: 1.50, category: 'alimentos' },
  { name: 'Jabón', price: 2.10, category: 'limpieza' },
  { name: 'Detergente', price: 4.50, category: 'limpieza' },
  { name: 'Papel', price: 3.80, category: 'limpieza' },
  { name: 'Coca Cola', price: 2.00, category: 'bebidas' },
  { name: 'Agua', price: 1.00, category: 'bebidas' },
  { name: 'Jugo', price: 2.50, category: 'bebidas' }
];

// Inicialización
window.onload = () => {
  // Cargar preferencia de modo oscuro
  const darkPref = localStorage.getItem('compralist_dark') === 'true';
  document.body.classList.toggle('dark', darkPref);
  updateDarkModeUi();
  syncToggleAria();

  // Inicializar tooltips
  if (typeof tippy !== 'undefined') {
    tippy('[data-tippy-content]', {
      placement: 'top',
      animation: 'scale',
      duration: 200,
      trigger: 'mouseenter',
      touch: false,
      maxWidth: 220,
      boundary: 'viewport',
      // Un popper oculto sigue montado y puede estirar el scrollWidth de la pagina.
      onHidden(instance) { instance.unmount(); },
    });
  }

  // Un fallo al leer datos no debe impedir que la app arranque.
  try {
    loadCategories();
  } catch (err) {
    console.error('loadCategories falló', err);
    state.categories = DEFAULT_CATEGORIES.map((c) => Object.assign({}, c));
    syncCategories();
  }

  try {
    loadSuggestions();
  } catch (err) {
    console.error('loadSuggestions falló', err);
    state.suggestions = [...defaultSuggestions];
  }
  try {
    loadData();
  } catch (err) {
    console.error('loadData falló', err);
    state.products = [];
    state.budget = 0;
    state.budgets = {};
    render();
  }

  // Mostrar onboarding si no se ha visto
  if (!localStorage.getItem('compralist_onboarding')) {
    setTimeout(() => {
      document.getElementById('onboardingModal').classList.add('active');
    }, 500);
  }

  setupProductInput();
  setupPhotoInputs();
  photosReady = initPhotos();
  document.addEventListener('click', handleGlobalClick);

  registerServiceWorker();
};

/** Mantiene sincronizados los aria-pressed/** Mantiene sincronizados los aria-pressed de los toggles de la cabecera. */
function syncToggleAria() {
  const darkBtn = document.getElementById('darkModeBtn');
  if (darkBtn) darkBtn.setAttribute('aria-pressed', String(document.body.classList.contains('dark')));
  const modeBtn = document.getElementById('modeBtn');
  if (modeBtn) modeBtn.setAttribute('aria-pressed', String(state.supermarketMode));
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // El service worker no funciona con file:// y solo tiene sentido servida por HTTP.
  if (!location.protocol.startsWith('http')) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(err => {
      console.warn('Service worker no registrado:', err);
    });
  });
}

// Modo oscuro
function toggleDarkMode() {
  document.body.classList.toggle('dark');
  const isDark = document.body.classList.contains('dark');
  localStorage.setItem('compralist_dark', String(isDark));
  updateDarkModeUi();
  syncToggleAria();
}

/** Actualiza el icono y la etiqueta del menu de tema. */
function updateDarkModeUi() {
  const isDark = document.body.classList.contains('dark');
  const use = document.querySelector('#darkModeBtn use');
  if (use) use.setAttribute('href', isDark ? '#i-sun' : '#i-moon');
  const label = document.getElementById('darkModeLabel');
  if (label) label.textContent = isDark ? 'Tema claro' : 'Tema oscuro';
}

// ========== ONBOARDING ==========
let currentSlide = 0;

function showSlide(index) {
  const slides = document.querySelectorAll('.onboarding-slide');
  const dots = document.querySelectorAll('.dot');
  slides.forEach(s => s.classList.add('hidden'));
  slides[index].classList.remove('hidden');
  dots.forEach((d, i) => {
    d.classList.toggle('active', i === index);
  });
  document.getElementById('onboardingPrev').disabled = index === 0;
  const tourBtn = document.getElementById('onboardingTour');
  if (index === 3) {
    tourBtn.style.display = 'block';
  } else {
    tourBtn.style.display = 'none';
  }
}

function nextSlide() {
  if (currentSlide < 3) {
    currentSlide++;
    showSlide(currentSlide);
  } else {
    completeOnboarding();
  }
}

function prevSlide() {
  if (currentSlide > 0) {
    currentSlide--;
    showSlide(currentSlide);
  }
}

function skipOnboarding() {
  completeOnboarding();
}

function completeOnboarding() {
  localStorage.setItem('compralist_onboarding', 'true');
  document.getElementById('onboardingModal').classList.remove('active');
}

function closeOnboarding(e) {
  if (e.target.classList.contains('modal')) {
    skipOnboarding();
  }
}

// ---- Tour guiado (driver.js) ----
// OJO: el bundle vendorizado NO expone un global `Driver`. Su forma real es:
//
//   this.driver.js = function(D){ ... return D.driver = ke ... }({})
//
// es decir, `this.driver.js = function(){}({})` asigna el RESULTADO de la IIFE, asi
// que `window.driver.js` es un objeto y la fabrica vive en `window.driver.js.driver`.
// La instancia expone setSteps()/drive() (no defineSteps()/start()) y las claves de
// config son overlayOpacity y stagePadding (no opacity ni padding).
// Se construye en un try/catch para que un fallo aqui no pueda abortar el resto de app.js.
let driver = null;
try {
  const factory = window.driver && window.driver.js && window.driver.js.driver;
  if (typeof factory === 'function') {
    driver = factory({
      animate: true,
      overlayOpacity: 0.75,
      stagePadding: 10,
      allowClose: true,
      doneBtnText: 'Finalizar',
      closeBtnText: 'Cerrar',
      nextBtnText: 'Siguiente',
      prevBtnText: 'Anterior',
    });
  } else {
    console.warn('driver.js no disponible: el tutorial quedara deshabilitado');
  }
} catch (err) {
  console.error('No se pudo inicializar el tour guiado:', err);
}

function startTour() {
  if (!driver) {
    showToast('El tutorial no está disponible', 'warning');
    return;
  }
  const details = document.getElementById('addDetails');
  const detailsBtn = document.getElementById('detailsToggle');
  if (details && details.classList.contains('hidden')) {
    details.classList.remove('hidden');
    if (detailsBtn) detailsBtn.setAttribute('aria-expanded', 'true');
  }
  suggestionsExpanded = true;
  syncSuggestionsVisibility();
  driver.setSteps([
    {
      element: '#productName',
      popover: {
        title: 'Agregar producto',
        description: 'Escribe aquí el nombre del producto. Luego presiona Enter o haz clic en "Agregar".',
        position: 'bottom',
      }
    },
    {
      element: '#productPrice',
      popover: {
        title: 'Precio (opcional)',
        description: 'Puedes escribir el precio unitario. Si lo dejas vacío, será 0.',
        position: 'bottom',
      }
    },
    {
      element: '#productCategory',
      popover: {
        title: 'Categoría',
        description: 'Selecciona una categoría para organizar mejor tus productos.',
        position: 'bottom',
      }
    },
    {
      element: '.suggestions-bar',
      popover: {
        title: 'Sugerencias rápidas',
        description: 'Haz clic en una sugerencia para agregarla automáticamente. Mantén presionado para editarla.',
        position: 'bottom',
      }
    },
    {
      element: '.progress-container',
      popover: {
        title: 'Progreso',
        description: 'Aquí verás cuántos productos has comprado y el porcentaje completado.',
        position: 'bottom',
      }
    },
    {
      element: '.budget-bar',
      popover: {
        title: 'Presupuesto',
        description: 'Puedes establecer un presupuesto en configuración. Te avisará cuando estés cerca del límite.',
        position: 'bottom',
      }
    },
    {
      element: '.bottom-nav',
      popover: {
        title: 'Navegación',
        description: 'Cambia entre la lista, estadísticas e historial.',
        position: 'top',
      }
    }
  ]);
  driver.drive();
  localStorage.setItem('compralist_tour', 'true');
}

function restartTour() {
  closeModal();
  startTour();
}

// ========== CRUD DE CATEGORÍAS ==========
let editingCategoryId = null;

/** Rellena los <select> de categoría a partir de state.categories. */
function renderCategorySelects() {
  const selects = ['productCategory', 'editCategory', 'newSuggestionCategory', 'editSuggestionCategory', 'photoCategory'];
  selects.forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const previous = el.value;
    el.innerHTML = (state.categories || [])
      .map((c) => '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.label) + '</option>')
      .join('');
    if (previous && categories[previous]) el.value = previous;
  });
}

/** Rellena los campos de presupuesto por categoría (se muestran/ocultan en runtime). */
function renderCategoryBudgetFields() {
  const box = document.getElementById('catBudgetFields');
  if (!box) return;
  const cats = (state.categories || []).filter((c) => c.id !== FALLBACK_CATEGORY);
  box.innerHTML = cats.map((c) =>
    '<label class="cat-budget-field">' +
      '<span>' + icon(c.icon) + ' ' + escapeHtml(c.label) + '</span>' +
      '<input type="text" inputmode="decimal" autocomplete="off" placeholder="—" data-cat="' +
        escapeHtml(c.id) + '" oninput="updateCategoryBudgetRealtime(this.dataset.cat)">' +
    '</label>'
  ).join('');
  (state.categories || []).forEach((c) => {
    const input = box.querySelector('input[data-cat="' + c.id + '"]');
    if (input && state.budgets[c.id]) input.value = state.budgets[c.id];
  });
}

function openCategoriesManager() {
  closeModal();
  editingCategoryId = null;
  renderCategoriesManager();
  // resetCategoryForm() es lo que puebla los selectores de icono y color.
  resetCategoryForm();
  document.getElementById('categoriesModal').classList.add('active');
}

function renderCategoriesManager() {
  const list = document.getElementById('catList');
  if (!list) return;
  const counts = countByCategory(state.products);
  const lastIndex = state.categories.length - 1;

  list.innerHTML = state.categories.map((c, i) => {
    const isFallback = c.id === FALLBACK_CATEGORY;
    const n = counts[c.id] || 0;
    // La de reserva queda siempre al final (loadCategories() lo garantiza), asi que
    // sus flechas se desactivan para no prometer algo que el almacenamiento revierte.
    const canUp = i > 0 && !isFallback;
    const canDown = i < lastIndex && !isFallback;
    return '<div class="cat-row" data-id="' + escapeHtml(c.id) + '">' +
      '<span class="cat-row-icon" style="color:' + catStyleColor(c) + '">' + icon(c.icon) + '</span>' +
      '<span class="cat-row-info">' +
        '<span class="cat-row-name">' + escapeHtml(c.label) + '</span>' +
        '<span class="cat-row-meta">' + n + ' producto' + (n === 1 ? '' : 's') +
          (isFallback ? ' · categoría de reserva' : '') + '</span>' +
      '</span>' +
      '<span class="cat-row-actions">' +
        '<button onclick="moveCategory(\'' + escapeHtml(c.id) + '\', -1)" title="Subir" aria-label="Subir ' +
          escapeHtml(c.label) + '"' + (canUp ? '' : ' disabled') + '>' + icon('up') + '</button>' +
        '<button onclick="moveCategory(\'' + escapeHtml(c.id) + '\', 1)" title="Bajar" aria-label="Bajar ' +
          escapeHtml(c.label) + '"' + (canDown ? '' : ' disabled') + '>' + icon('down') + '</button>' +
        '<button onclick="editCategory(\'' + escapeHtml(c.id) + '\')" title="Editar" aria-label="Editar ' +
          escapeHtml(c.label) + '"' + (isFallback ? ' disabled' : '') + '>' + icon('pencil') + '</button>' +
        '<button class="danger" onclick="deleteCategory(\'' + escapeHtml(c.id) + '\')" title="Eliminar" aria-label="Eliminar ' +
          escapeHtml(c.label) + '"' + (isFallback ? ' disabled' : '') + '>' + icon('trash') + '</button>' +
      '</span>' +
    '</div>';
  }).join('');
}

function countByCategory(products) {
  const counts = {};
  (products || []).forEach((p) => {
    const c = normalizeCategory(p.category);
    counts[c] = (counts[c] || 0) + 1;
  });
  return counts;
}

function moveCategory(id, delta) {
  const i = state.categories.findIndex((c) => c.id === id);
  const j = i + delta;
  if (i === -1 || j < 0 || j >= state.categories.length) return;
  const [item] = state.categories.splice(i, 1);
  state.categories.splice(j, 0, item);
  saveCategories();
  renderCategoriesManager();
}

function editCategory(id) {
  const c = categories[id];
  if (!c) return;
  if (id === FALLBACK_CATEGORY) {
    showToast('La categoría de reserva no se puede editar', 'warning');
    return;
  }
  editingCategoryId = id;
  document.getElementById('catFormTitle').textContent = 'Editar categoría';
  document.getElementById('catName').value = c.label;
  renderIconPicker(c.icon);
  renderColorPicker(c.color);
  document.getElementById('catSubmitBtn').textContent = 'Guardar';
  document.getElementById('catCancelBtn').classList.remove('hidden');
}

function resetCategoryForm() {
  editingCategoryId = null;
  document.getElementById('catFormTitle').textContent = 'Nueva categoría';
  document.getElementById('catName').value = '';
  renderIconPicker('cart');
  renderColorPicker(CATEGORY_COLORS[0]);
  document.getElementById('catSubmitBtn').textContent = 'Agregar';
  document.getElementById('catCancelBtn').classList.add('hidden');
}

let pendingIcon = 'cart';
let pendingColor = '#0f766e';

function renderIconPicker(selected) {
  pendingIcon = selected;
  document.getElementById('catIconPicker').innerHTML = CATEGORY_ICONS.map((name) =>
    '<button type="button" data-icon="' + name + '" onclick="pickCategoryIcon(this.dataset.icon)"' +
    ' aria-label="Icono ' + name + '" aria-pressed="' + (name === selected) + '">' +
    icon(name) + '</button>'
  ).join('');
}

function renderColorPicker(selected) {
  pendingColor = selected;
  document.getElementById('catColorPicker').innerHTML = CATEGORY_COLORS.map((color) =>
    '<button type="button" class="color-swatch" data-color="' + color + '"' +
    ' style="background:' + color + '" onclick="pickCategoryColor(this.dataset.color)"' +
    ' aria-label="Color ' + color + '" aria-pressed="' + (color === selected) + '"></button>'
  ).join('');
}

function pickCategoryIcon(name) {
  if (!CATEGORY_ICONS.includes(name)) return;
  renderIconPicker(name);
}

function pickCategoryColor(color) {
  renderColorPicker(color);
}

function submitCategoryForm() {
  const label = document.getElementById('catName').value.trim().slice(0, 24);
  if (!label) {
    showToast('Escribe un nombre para la categoría', 'warning');
    document.getElementById('catName').focus();
    return;
  }

  if (editingCategoryId) {
    const c = categories[editingCategoryId];
    if (!c) return;
    c.label = label;
    c.icon = pendingIcon;
    c.color = pendingColor;
    saveCategories();
    renderCategoriesManager();
    renderSuggestionsTable();
    resetCategoryForm();
    showToast('Categoría actualizada');
    return;
  }

  const taken = new Set(state.categories.map((c) => c.id));
  const dupLabel = state.categories.some((c) => c.label.toLowerCase() === label.toLowerCase());
  if (dupLabel) {
    showToast('Ya existe una categoría con ese nombre', 'warning');
    return;
  }
  const id = slugifyCategory(label, taken);
  state.categories.push({ id, label, color: pendingColor, icon: pendingIcon });
  saveCategories();
  renderCategoriesManager();
  resetCategoryForm();
  showToast('Categoría creada');
}

/**
 * Borra una categoría y reasigna a la de reserva sus productos, sugerencias y
 * presupuesto, para no dejar referencias colgando.
 */
function deleteCategory(id) {
  if (id === FALLBACK_CATEGORY) {
    showToast('La categoría de reserva no se puede eliminar', 'warning');
    return;
  }
  const c = categories[id];
  if (!c) return;

  const affected = state.products.filter((p) => p.category === id).length;
  const extra = affected === 1 ? '1 producto' : affected + ' productos';
  const target = getCategory(FALLBACK_CATEGORY).label;
  if (!confirm('¿Eliminar "' + c.label + '"? ' + (affected ? extra + ' pasarán a "' + target + '".' : ''))) return;

  const previousProducts = JSON.parse(JSON.stringify(state.products));
  const previousSuggestions = JSON.parse(JSON.stringify(state.suggestions));
  const previousBudgets = Object.assign({}, state.budgets);
  const previousCategories = JSON.parse(JSON.stringify(state.categories));

  state.products.forEach((p) => { if (p.category === id) p.category = FALLBACK_CATEGORY; });
  state.suggestions.forEach((s) => { if (s.category === id) s.category = FALLBACK_CATEGORY; });
  delete state.budgets[id];
  state.categories = state.categories.filter((x) => x.id !== id);

  saveCategories();
  saveSuggestions();
  saveData();

  showToast('Categoría eliminada', 'warning', function () {
    state.categories = previousCategories;
    state.products = previousProducts;
    state.suggestions = previousSuggestions;
    state.budgets = previousBudgets;
    saveCategories();
    saveSuggestions();
    saveData();
    renderCategoriesManager();
    showToast('Categoría restaurada');
  });
}

/** Devuelve las 4 categorías predeterminadas sin borrar las que haya creado el usuario. */
function restoreDefaultCategories() {
  const missing = DEFAULT_CATEGORIES.filter((def) => !state.categories.some((c) => c.id === def.id));
  if (missing.length === 0) {
    showToast('Las 4 predeterminadas ya están', 'warning');
    return;
  }
  const previous = JSON.parse(JSON.stringify(state.categories));
  missing.forEach((def) => state.categories.push(Object.assign({}, def)));
  saveCategories();
  renderCategoriesManager();
  showToast(`${missing.length} categoría(s) restaurada(s)`, 'success', function () {
    state.categories = previous;
    saveCategories();
    renderCategoriesManager();
    showToast('Cambio deshecho');
  });
}

// ========== SUGERENCIAS ==========
function updateSuggestionsBadges() {
  const count = state.suggestions.length;
  const max = MAX_SUGGESTIONS;
  const badge = document.getElementById('suggestionsBadge');
  const configBadge = document.getElementById('configBadge');
  const configCount = document.getElementById('configSuggestionsCount');
  const managerBadge = document.getElementById('managerBadge');

  if (badge) {
    badge.textContent = `${count}/${max}`;
    badge.className = 'suggestions-badge';
    if (count >= max) {
      badge.classList.add('danger');
    } else if (count >= max - 4) {
      badge.classList.add('warning');
    }
    badge.setAttribute('title', `${count} de ${max} sugerencias`);
  }

  if (configBadge) configBadge.textContent = count;
  if (configCount) configCount.textContent = `${count}/${max}`;
  if (managerBadge) managerBadge.textContent = `(${count}/${max})`;
}

function loadSuggestions() {
  const saved = localStorage.getItem('compralist_suggestions');
  if (saved) {
    const parsed = safeParse(saved, null);
    if (Array.isArray(parsed)) {
      state.suggestions = normalizeSuggestions(parsed);
      saveSuggestions();
    } else {
      quarantine('suggestions', saved);
      state.suggestions = [...defaultSuggestions];
      saveSuggestions();
    }
  } else {
    state.suggestions = [...defaultSuggestions];
    saveSuggestions();
  }
  updateSuggestionsBadges();
  renderSuggestions();
}

/**
 * Guarda una copia de un payload corrupto bajo una clave que NO parece una fecha
 * (para que no aparezca en el historial ni la borre cleanInvalidData) y elimina la
 * clave original, de modo que la app pueda volver a arrancar.
 */
function quarantine(name, raw) {
  try {
    localStorage.setItem(CORRUPT_PREFIX + name, raw);
    if (name !== 'suggestions') localStorage.removeItem(`compralist_${name}`);
  } catch (err) {
    console.error('No se pudo aislar el dato corrupto:', err);
  }
}

function saveSuggestions() {
  localStorage.setItem('compralist_suggestions', JSON.stringify(state.suggestions));
  updateSuggestionsBadges();
}

let suggestionsExpanded = true;

/** Colapsa sugerencias cuando hay productos, abiertas con la lista vacia. */
function syncSuggestionsVisibility() {
  const section = document.getElementById('suggestionsSection');
  const toggle = document.getElementById('suggestionsToggle');
  if (!section || !toggle) return;
  section.classList.toggle('collapsed', !suggestionsExpanded);
  toggle.setAttribute('aria-expanded', String(suggestionsExpanded));
}

function toggleSuggestions() {
  suggestionsExpanded = !suggestionsExpanded;
  syncSuggestionsVisibility();
}

function renderSuggestions() {
  const bar = document.getElementById('suggestionsBar');
  if (!bar) return;
  bar.innerHTML = '';

  const currentNames = state.products.map(p => p.name.toLowerCase());
  const available = state.suggestions.filter(s => !currentNames.includes(s.name.toLowerCase()));
  const toShow = available.length > 0 ? available : state.suggestions;

  toShow.slice(0, MAX_SUGGESTIONS).forEach((item) => {
    const cat = getCategory(item.category);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'suggestion-chip';
    chip.dataset.index = String(state.suggestions.indexOf(item));
    chip.setAttribute('aria-label', `Agregar ${item.name} a la lista. Mantén pulsado para editar.`);
    chip.innerHTML = `
      <span class="cat-chip" style="color:${catStyleColor(cat)}">${icon(cat.icon)}</span>
      <span>${escapeHtml(item.name)}</span>
      <span class="price-tag">$${item.price.toFixed(2)}</span>
      <div class="press-indicator" aria-hidden="true"></div>
    `;

    chip.addEventListener('mousedown', handlePressStart);
    chip.addEventListener('touchstart', handlePressStart, {passive: true});
    chip.addEventListener('mouseup', handlePressEnd);
    chip.addEventListener('touchend', handlePressEnd);
    chip.addEventListener('mouseleave', handlePressCancel);
    chip.addEventListener('touchmove', handlePressCancel);
    chip.addEventListener('contextmenu', e => e.preventDefault());

    chip.addEventListener('click', (e) => {
      if (!isLongPress) {
        document.getElementById('productName').value = item.name;
        document.getElementById('productPrice').value = item.price;
        document.getElementById('productCategory').value = normalizeCategory(item.category);
        addProduct();
      }
    });

    bar.appendChild(chip);
  });

  syncSuggestionsVisibility();
}

function handlePressStart(e) {
  isLongPress = false;
  const chip = e.currentTarget;
  chip.classList.add('pressing');
  
  if (navigator.vibrate) navigator.vibrate(50);
  
  longPressTimer = setTimeout(() => {
    isLongPress = true;
    chip.classList.remove('pressing');
    const index = parseInt(chip.dataset.index);
    openEditSuggestion(index);
  }, LONG_PRESS_DURATION);
}

function handlePressEnd(e) {
  clearTimeout(longPressTimer);
  const chip = e.currentTarget;
  chip.classList.remove('pressing');
}

function handlePressCancel(e) {
  clearTimeout(longPressTimer);
  const chip = e.currentTarget;
  chip.classList.remove('pressing');
}

function openEditSuggestion(index) {
  const suggestion = state.suggestions[index];
  if (!suggestion) return;
  
  document.getElementById('editSuggestionIndex').value = index;
  document.getElementById('editSuggestionName').value = suggestion.name;
  document.getElementById('editSuggestionPrice').value = suggestion.price;
  document.getElementById('editSuggestionCategory').value = suggestion.category;
  
  document.getElementById('editSuggestionModal').classList.add('active');
}

function saveSuggestionEdit() {
  const index = parseInt(document.getElementById('editSuggestionIndex').value);
  const suggestion = state.suggestions[index];
  if (!suggestion) return;

  const name = document.getElementById('editSuggestionName').value.trim().slice(0, 60);
  if (!name) {
    showToast('El nombre no puede quedar vacío', 'warning');
    return;
  }
  const clash = state.suggestions.find((s, i) => i !== index && s.name.toLowerCase() === name.toLowerCase());
  if (clash) {
    showToast('Ya existe una sugerencia con ese nombre', 'warning');
    return;
  }

  const selectedCat = document.getElementById('editSuggestionCategory').value;
  suggestion.name = name;
  suggestion.price = parseMoney(document.getElementById('editSuggestionPrice').value);
  suggestion.category = categories[selectedCat] ? selectedCat : 'otros';

  saveSuggestions();
  renderSuggestions();
  renderSuggestionsTable();
  closeModal();
  showToast('Sugerencia actualizada');
}

/** Borra una sugerencia con opción de deshacer (sin confirm()). */
function removeSuggestion(index) {
  const suggestion = state.suggestions[index];
  if (!suggestion) return;
  state.suggestions.splice(index, 1);
  saveSuggestions();
  renderSuggestions();
  renderSuggestionsTable();
  closeModal();
  showToast(`"${suggestion.name}" eliminada`, 'warning', () => {
    state.suggestions.splice(Math.min(index, state.suggestions.length), 0, suggestion);
    saveSuggestions();
    renderSuggestions();
    renderSuggestionsTable();
    showToast('Sugerencia restaurada');
  });
}

function deleteSuggestionFromEdit() {
  removeSuggestion(parseInt(document.getElementById('editSuggestionIndex').value));
}

function addToSuggestions(product) {
  const exists = state.suggestions.find(s => s.name.toLowerCase() === product.name.toLowerCase());
  if (!exists) {
    state.suggestions.unshift({
      name: product.name.slice(0, 60),
      price: parseMoney(product.price),
      category: categories[product.category] ? product.category : 'otros'
    });
    if (state.suggestions.length > MAX_SUGGESTIONS) state.suggestions.length = MAX_SUGGESTIONS;
    saveSuggestions();
    renderSuggestions();
    return true;
  }
  return false;
}

function openSuggestionsManager() {
  closeModal();
  renderSuggestionsTable();
  updateSuggestionsBadges();
  document.getElementById('suggestionsModal').classList.add('active');
}

function renderSuggestionsTable() {
  const tbody = document.getElementById('suggestionsTableBody');
  tbody.innerHTML = '';
  
  state.suggestions.forEach((item, index) => {
    const cat = getCategory(item.category);
    const row = document.createElement('div');
    row.className = 'suggestion-table-row';
    row.innerHTML = `
      <div class="suggestion-name">
        <span class="cat-chip" style="color:${catStyleColor(cat)}">${icon(cat.icon)}</span> ${escapeHtml(item.name)}
      </div>
      <div class="suggestion-price">$${item.price.toFixed(2)}</div>
      <div class="suggestion-category">${cat.label}</div>
      <button class="suggestion-delete" onclick="deleteSuggestionFromManager(${index})"
              title="Eliminar" aria-label="Eliminar ${escapeHtml(item.name)} de las sugerencias">
        <svg class="icon icon-inline" aria-hidden="true"><use href="#i-trash"/></svg>
      </button>
    `;
    
    row.addEventListener('dblclick', () => {
      openEditSuggestion(index);
      closeModal();
      setTimeout(() => {
        document.getElementById('editSuggestionModal').classList.add('active');
      }, 100);
    });
    
    tbody.appendChild(row);
  });
  
  if (state.suggestions.length === 0) {
    tbody.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--text-secondary);">No hay sugerencias guardadas</div>';
  }
}

function addNewSuggestion() {
  const name = document.getElementById('newSuggestionName').value.trim().slice(0, 60);
  const price = parseMoney(document.getElementById('newSuggestionPrice').value);
  const category = document.getElementById('newSuggestionCategory').value;
  
  if (!name) {
    showToast('Ingresa un nombre para la sugerencia', 'warning');
    return;
  }
  
  if (state.suggestions.length >= MAX_SUGGESTIONS) {
    showToast('Máximo 20 sugerencias permitidas', 'warning');
    return;
  }
  
  const exists = state.suggestions.find(s => s.name.toLowerCase() === name.toLowerCase());
  if (exists) {
    showToast('Esta sugerencia ya existe', 'warning');
    return;
  }
  
  state.suggestions.unshift({ name, price, category });
  saveSuggestions();
  renderSuggestionsTable();
  renderSuggestions();
  
  document.getElementById('newSuggestionName').value = '';
  document.getElementById('newSuggestionPrice').value = '';
  
  showToast('Sugerencia agregada', 'success');
}

function deleteSuggestionFromManager(index) {
  removeSuggestion(index);
}

function restoreDefaultSuggestions() {
  const previous = [...state.suggestions];
  state.suggestions = [...defaultSuggestions];
  saveSuggestions();
  renderSuggestionsTable();
  renderSuggestions();
  showToast(`${defaultSuggestions.length} sugerencias restauradas`, 'success', () => {
    state.suggestions = previous;
    saveSuggestions();
    renderSuggestionsTable();
    renderSuggestions();
    showToast('Cambio deshecho');
  });
}

// ========== LIMPIEZA DE DATOS INVÁLIDOS ==========
function cleanInvalidData() {
  const keys = Object.keys(localStorage);
  let removed = 0;
  let kept = 0;

  // Solo se tocan las claves con forma de lista (compralist_YYYY-MM-DD).
  // Antes se borraba cualquier clave compralist_* cuyo sufijo no fuese fecha, lo que
  // destruia las preferencias (dark, onboarding, tour, suggestions).
  keys.forEach(key => {
    if (!key.startsWith('compralist_')) return;
    const match = key.match(LIST_KEY_RE);
    if (!match) {
      kept++; // preferencia o copia aislada: no se toca
      return;
    }
    if (!isValidDate(match[1])) {
      localStorage.removeItem(key);
      removed++;
    }
  });

  const suffix = kept > 0 ? ` (${kept} preferencia(s) intactas)` : '';
  if (removed > 0) {
    showToast(`${removed} lista(s) con fechas inválidas eliminadas${suffix}`, 'success');
    const statsModal = document.getElementById('statsModal');
    if (statsModal && statsModal.classList.contains('active') && document.getElementById('modalTitle').textContent.includes('Historial')) {
      renderHistory();
    }
  } else {
    showToast(`No se encontraron fechas inválidas${suffix}`, 'success');
  }
}

/** Copias aisladas de datos corruptos, para que el usuario no las pierda en silencio. */
function listQuarantined() {
  return Object.keys(localStorage)
    .filter(k => k.startsWith(CORRUPT_PREFIX))
    .sort();
}

function renderQuarantine() {
  const box = document.getElementById('quarantineBox');
  if (!box) return;
  const items = listQuarantined();
  if (items.length === 0) {
    box.innerHTML = '';
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="cleanup-info mb-2">
      Se aislaron ${items.length} bloque(s) con datos dañados para que la app no falle.
      Descárgalos si contienen información que quieras recuperar.
    </div>
    ${items.map(k => `
      <div class="quarantine-row">
        <code>${escapeHtml(k)}</code>
        <button class="btn btn-secondary" onclick="downloadQuarantined('${k}')" title="Descargar copia" aria-label="Descargar copia">${icon('download')}</button>
        <button class="btn btn-danger" onclick="discardQuarantined('${k}')" title="Descartar" aria-label="Descartar copia">${icon('trash')}</button>
      </div>
    `).join('')}
  `;
}

function downloadQuarantined(key) {
  const raw = localStorage.getItem(key);
  if (raw == null) return;
  const blob = new Blob([raw], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${key}.txt`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Copia descargada');
}

function discardQuarantined(key) {
  localStorage.removeItem(key);
  renderQuarantine();
  showToast('Copia descartada');
}

function isValidDate(dateString) {
  const regex = /^\d{4}-\d{2}-\d{2}$/;
  if (!regex.test(dateString)) return false;
  
  const date = new Date(dateString);
  const timestamp = date.getTime();
  
  if (typeof timestamp !== 'number' || Number.isNaN(timestamp)) return false;
  
  return dateString === date.toISOString().split('T')[0];
}

// ========== DATOS ==========
function getStorageKey() {
  return `compralist_${state.date}`;
}

function loadData() {
  const key = getStorageKey();
  const saved = localStorage.getItem(key);
  if (saved) {
    const data = safeParse(saved, null);
    if (data && typeof data === 'object') {
      state.products = normalizeProducts(data.products);
      state.budget = parseMoney(data.budget);
      state.budgets = normalizeBudgets(data.budgets);
    } else {
      // Aislar el payload roto: si no, una sola lista corrupta deja la app sin arrancar
      // y no habria forma de borrarla desde la interfaz.
      quarantine(state.date, saved);
      localStorage.removeItem(key);
      state.products = [];
      state.budget = 0;
      state.budgets = {};
    }
  } else {
    state.products = [];
    state.budget = 0;
    state.budgets = {};
  }
  
  suggestionsExpanded = state.products.length === 0;
  syncConfigInputs();
  render();
  renderSuggestions();
}

/** Vuelca el estado en los campos de Configuracion (presupuesto total y por categoria). */
function syncConfigInputs() {
  const dateInput = document.getElementById('configDate');
  const budgetInput = document.getElementById('configBudget');
  if (dateInput) dateInput.value = state.date;
  if (budgetInput) budgetInput.value = state.budget || '';
  document.querySelectorAll('#catBudgetFields input[data-cat]').forEach((input) => {
    input.value = state.budgets[input.dataset.cat] || '';
  });
}

function saveData() {
  localStorage.setItem(getStorageKey(), JSON.stringify({
    products: state.products,
    budget: state.budget,
    budgets: state.budgets,
    date: state.date
  }));
  render();
  renderSuggestions();
}

function changeDate() {
  const next = document.getElementById('configDate').value;
  if (!isValidDate(next)) {
    showToast('Fecha no válida', 'warning');
    syncConfigInputs();
    return;
  }
  state.date = next;
  loadData();
  closeModal();
  showToast('Fecha cambiada');
}

function updateBudgetRealtime() {
  state.budget = parseMoney(document.getElementById('configBudget').value);
  updateProgress();
}

function updateCategoryBudgetRealtime(cat) {
  const input = document.querySelector('#catBudgetFields input[data-cat="' + cat + '"]');
  if (!input) return;
  const value = parseMoney(input.value);
  if (value > 0) {
    state.budgets[cat] = value;
  } else {
    delete state.budgets[cat];
  }
}

function saveConfig() {
  state.budget = parseMoney(document.getElementById('configBudget').value);
  const raw = {};
  document.querySelectorAll('#catBudgetFields input[data-cat]').forEach((input) => {
    raw[input.dataset.cat] = input.value;
  });
  state.budgets = normalizeBudgets(raw);
  saveData();
  closeModal();
  showToast('Configuración guardada');
}

// ========== PRODUCTOS ==========
/**
 * Crea, guarda y pinta un producto nuevo. Devuelve el producto creado.
 * No muestra toasts: cada flujo decide su mensaje y llama a checkBudgetAlerts().
 */
function createProduct(name, price, category, photoId = null) {
  const cleanName = String(name || '').trim().slice(0, 120);
  const product = {
    id: nextId(),
    name: cleanName,
    price: parseMoney(price),
    quantity: 1,
    category: normalizeCategory(category),
    bought: false,
    photoId: photoId || peekPhotoRef(cleanName)
  };
  state.products.unshift(product);
  addToSuggestions(product);
  suggestionsExpanded = false;
  saveData();
  if (navigator.vibrate) navigator.vibrate(40);
  // Si las referencias aun estaban cargando, heredar la foto en cuanto lleguen.
  if (!product.photoId) {
    photosReady.then(() => {
      if (product.photoId || !state.products.includes(product)) return;
      const ref = peekPhotoRef(product.name);
      if (!ref) return;
      product.photoId = ref;
      saveData();
    });
  }
  return product;
}

function addProduct() {
  const nameInput = document.getElementById('productName');
  const priceInput = document.getElementById('productPrice');
  const name = nameInput.value.trim();
  const rawPrice = priceInput.value;
  const price = parseMoney(rawPrice);
  const categoryInput = document.getElementById('productCategory');
  const category = categories[categoryInput.value] ? categoryInput.value : 'otros';

  if (!name) {
    showToast('Ingresa el nombre del producto', 'warning');
    nameInput.focus();
    return;
  }

  createProduct(name, price, category);

  nameInput.value = '';
  priceInput.value = '';
  closeAutocomplete();
  nameInput.focus();

  // Aviso si se escribio algo que no se pudo interpretar como precio.
  if (String(rawPrice).trim() !== '' && price === 0) {
    showToast('Precio no válido, se guardó como 0', 'warning');
    return; // el precio ya se rechazo: no encima otro aviso encima
  }
  showToast('Producto agregado', 'success');
  checkBudgetAlerts();
}

/** IDs numericos y monotonos: se interpolan sin comillas en los onclick inline. */
function nextId() {
  lastId = Math.max(lastId + 1, Date.now());
  return lastId;
}

function toggleBought(id) {
  const product = state.products.find(p => p.id === id);
  if (product) {
    product.bought = !product.bought;
    
    const idx = state.products.indexOf(product);
    state.products.splice(idx, 1);
    if (product.bought) {
      state.products.push(product);
    } else {
      state.products.unshift(product);
    }
    
    saveData();
    if (navigator.vibrate) navigator.vibrate(30);
    checkBudgetAlerts();
  }
}

function changeQuantity(id, delta) {
  const product = state.products.find(p => p.id === id);
  if (product && product.quantity + delta > 0) {
    product.quantity += delta;
    saveData();
    if (navigator.vibrate) navigator.vibrate(20);
    checkBudgetAlerts();
  }
}

function openEdit(id) {
  const product = state.products.find(p => p.id === id);
  if (!product) return;
  
  closeRowMenus();
  closeAppMenu();
  document.getElementById('editId').value = product.id;
  document.getElementById('editName').value = product.name;
  document.getElementById('editPrice').value = product.price;
  document.getElementById('editQty').value = product.quantity;
  document.getElementById('editCategory').value = categories[product.category] ? product.category : 'otros';
  
  resetEditPhotoForm();
  const refId = peekPhotoRef(product.name);
  editPhotoState.existingId = product.photoId || refId || null;
  editPhotoState.existingFromRef = !product.photoId && !!refId;
  refreshEditPhotoPreview(product);
  document.getElementById('editModal').classList.add('active');
}

async function saveEdit() {
  const id = parseInt(document.getElementById('editId').value);
  const product = state.products.find(p => p.id === id);
  if (!product) return;

  const name = document.getElementById('editName').value.trim().slice(0, 120);
  if (!name) {
    showToast('El nombre no puede quedar vacío', 'warning');
    return;
  }
  const rawQty = document.getElementById('editQty').value;
  if (parseInt(rawQty, 10) < 1) {
    showToast('La cantidad debe ser 1 o mayor', 'warning');
    return;
  }
  const rawPrice = document.getElementById('editPrice').value;
  const price = parseMoney(rawPrice);
  if (String(rawPrice).trim() !== '' && price === 0) {
    showToast('Precio no válido, se guardará como 0', 'warning');
  }

  const selectedCat = document.getElementById('editCategory').value;
  const previousName = product.name;
  const previousPhotoId = product.photoId || null;
  const previousRef = peekPhotoRef(name);
  let newPhotoId = null;

  try {
    if (editPhotoState.processPromise) await editPhotoState.processPromise;
    if (editPhotoState.newData) {
      newPhotoId = await savePhotoRecord(editPhotoState.newData);
      product.photoId = newPhotoId;
      await setPhotoReference(name, newPhotoId);
    } else if (editPhotoState.remove) {
      product.photoId = null;
      await removePhotoReference(name);
      if (normalizePhotoName(previousName) !== normalizePhotoName(name)) {
        await removePhotoReference(previousName);
      }
    } else if (!product.photoId) {
      const ref = peekPhotoRef(name);
      if (ref) product.photoId = ref;
    } else if (normalizePhotoName(previousName) !== normalizePhotoName(name)) {
      await setPhotoReference(name, product.photoId);
    }
  } catch (err) {
    console.error('No se pudo guardar la foto', err);
    showToast(PHOTO_QUOTA_MSG, 'danger');
    return;
  }

  product.name = name;
  product.price = price;
  product.quantity = parseQty(rawQty);
  product.category = categories[selectedCat] ? selectedCat : 'otros';

  saveData();
  closeModal();
  showToast('Producto actualizado');
  checkBudgetAlerts();

  if (previousPhotoId && previousPhotoId !== product.photoId) cleanupPhotoIfUnused(previousPhotoId);
  if (newPhotoId && previousRef && previousRef !== newPhotoId) cleanupPhotoIfUnused(previousRef);
  if (newPhotoId) hydratePhotoThumbs();
}

/** Borra un producto con opción de deshacer (sin confirm()). */
function deleteProduct(id) {
  const index = state.products.findIndex(p => p.id === id);
  if (index === -1) return;
  const [product] = state.products.splice(index, 1);
  saveData();
  if (navigator.vibrate) navigator.vibrate(20);
  showToast(`"${product.name}" eliminado`, 'warning', () => {
    state.products.splice(Math.min(index, state.products.length), 0, product);
    saveData();
    showToast('Producto restaurado');
  });
}

function addProductToSuggestions(productId) {
  closeRowMenus();
  const product = state.products.find(p => p.id === productId);
  if (!product) return;
  const added = addToSuggestions(product);
  if (added) {
    showToast(icon('star') + ' Agregado a sugerencias', 'star');
    if (navigator.vibrate) navigator.vibrate([50, 30, 50]);
  } else {
    showToast('Este producto ya está en sugerencias', 'warning');
  }
}

function clearAll() {
  // El mensaje anterior decia "de hoy" pero state.date puede ser cualquier fecha
  // cargada desde el historial o la configuracion.
  const previous = [...state.products];
  if (previous.length === 0) {
    closeModal();
    showToast('La lista ya está vacía');
    return;
  }
  state.products = [];
  saveData();
  closeModal();
  showToast(`${previous.length} producto(s) eliminado(s)`, 'warning', () => {
    state.products = previous;
    saveData();
    showToast('Lista restaurada');
  });
}

// ========== RENDER ==========
/** Fila de producto reutilizada por lista normal y modo compra agrupado. */
function renderProductRow(product) {
  const cat = getCategory(product.category);
  const safeName = escapeHtml(product.name);
  const price = parseMoney(product.price);
  const qty = parseQty(product.quantity);
  const total = price * qty;
  const catColor = catStyleColor(cat);
  const photoId = product.photoId ? String(product.photoId) : '';

  return `
    <div class="product-card ${product.bought ? 'bought' : ''} ${photoId ? 'has-photo' : ''}" data-id="${product.id}">
      <div class="product-main">
        <div class="checkbox-wrapper">
          <input type="checkbox" ${product.bought ? 'checked' : ''}
                 onchange="toggleBought(${product.id})"
                 aria-label="Marcar ${safeName} como comprado">
          <div class="checkbox-visual" aria-hidden="true"><svg class="icon icon-inline"><use href="#i-check"/></svg></div>
        </div>

        ${photoId ? `<button class="photo-thumb hidden" type="button" data-photo-id="${escapeHtml(photoId)}"
                onclick="openPhotoViewer(${product.id})" aria-label="Ver foto de ${safeName}">
          <img alt="" class="hidden">
        </button>` : ''}

        <div class="product-info">
          <div class="product-name">${safeName}</div>
          <div class="product-meta">
            <div class="qty-controls" role="group" aria-label="Cantidad de ${safeName}">
              <button class="qty-btn" type="button" onclick="changeQuantity(${product.id}, -1)"
                      aria-label="Quitar una unidad de ${safeName}">&minus;</button>
              <span class="qty-value">${qty}</span>
              <button class="qty-btn" type="button" onclick="changeQuantity(${product.id}, 1)"
                      aria-label="Añadir una unidad de ${safeName}">+</button>
            </div>
            <span class="unit-price">$${price.toFixed(2)} c/u</span>
            <span class="category-badge cat-chip" style="color:${catColor}">
              <span class="cat-dot" style="color:${catColor}" aria-hidden="true"></span>${escapeHtml(cat.label)}
            </span>
          </div>
        </div>

        <div class="total-price">$${total.toFixed(2)}</div>

        <div class="row-menu-wrap">
          <button class="row-menu-btn" type="button" onclick="toggleRowMenu(event, ${product.id})"
                  aria-label="Más opciones de ${safeName}" aria-haspopup="true" aria-expanded="false">
            <svg class="icon" aria-hidden="true"><use href="#i-dots"/></svg>
          </button>
          <div class="row-menu hidden" id="rowMenu_${product.id}" role="menu">
            <button class="action-btn edit" type="button" role="menuitem" onclick="openEdit(${product.id})">
              ${icon('pencil')}<span>Editar</span>
            </button>
            <button class="action-btn star" type="button" role="menuitem" onclick="addProductToSuggestions(${product.id})">
              ${icon('star')}<span>Sugerencia</span>
            </button>
            <button class="action-btn delete" type="button" role="menuitem" onclick="deleteProduct(${product.id})">
              ${icon('trash')}<span>Eliminar</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const list = document.getElementById('productList');
  const empty = document.getElementById('emptyState');

  if (state.products.length === 0) {
    list.innerHTML = '';
    empty.classList.remove('hidden');
    updateProgress();
    return;
  }

  empty.classList.add('hidden');

  const pending = state.products.filter(p => !p.bought);
  const bought = state.products.filter(p => p.bought);
  let html = '';

  if (state.supermarketMode) {
    // Modo compra: solo pendientes, agrupados por categoria en el orden editable
    // de state.categories para recorrer los pasillos siempre igual.
    const grouped = {};
    pending.forEach(p => {
      const cid = normalizeCategory(p.category);
      if (!grouped[cid]) grouped[cid] = [];
      grouped[cid].push(p);
    });
    (state.categories || []).forEach((c) => {
      const items = grouped[c.id];
      if (!items || items.length === 0) return;
      const cat = getCategory(c.id);
      html += `
        <div class="shop-group">
          <div class="shop-group-title">
            <span class="cat-dot" style="color:${catStyleColor(cat)}" aria-hidden="true"></span>
            <span>${escapeHtml(cat.label)}</span>
            <span>· ${items.length}</span>
          </div>
          ${items.map(renderProductRow).join('')}
        </div>
      `;
    });
    if (!html) {
      html = '<div class="list-section-heading">Todo comprado</div>';
    }
  } else {
    html += pending.map(renderProductRow).join('');
    if (bought.length > 0) {
      html += `<div class="list-section-heading">Comprados · ${bought.length}</div>`;
      html += bought.map(renderProductRow).join('');
    }
  }

  list.innerHTML = html;
  updateProgress();
  hydratePhotoThumbs();
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function categoryTotals() {
  const totals = {};
  Object.keys(categories).forEach(cat => { totals[cat] = 0; });
  state.products.forEach(p => {
    const cat = categories[p.category] ? p.category : 'otros';
    totals[cat] += parseMoney(p.price) * parseQty(p.quantity);
  });
  return totals;
}

function updateProgress() {
  const total = state.products.reduce((sum, p) => sum + (p.price * p.quantity), 0);
  const bought = state.products.filter(p => p.bought).length;
  const totalItems = state.products.length;
  const pending = totalItems - bought;
  const percent = totalItems > 0 ? (bought / totalItems) * 100 : 0;

  document.getElementById('progressText').textContent = `${bought} de ${totalItems} productos`;
  document.getElementById('progressPercent').textContent = `${Math.round(percent)}%`;

  const bar = document.getElementById('progressBar');
  bar.style.width = `${percent}%`;
  bar.className = 'progress-bar-fill';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuenow', String(Math.round(percent)));
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-label', 'Progreso de la compra');

  document.getElementById('budgetDisplay').textContent = `$${state.budget.toFixed(2)}`;
  document.getElementById('spentDisplay').textContent = `$${total.toFixed(2)}`;

  const remaining = state.budget - total;
  const remainingBox = document.getElementById('remainingBox');
  const remainingDisplay = document.getElementById('remainingDisplay');

  remainingDisplay.textContent = `$${remaining.toFixed(2)}`;
  remainingBox.className = 'budget-item';

  const shoppingRemaining = document.getElementById('shoppingRemaining');
  if (shoppingRemaining) {
    shoppingRemaining.textContent = `$${remaining.toFixed(2)}`;
    shoppingRemaining.className = 'shopping-remaining';
  }
  const shoppingCount = document.getElementById('shoppingCount');
  if (shoppingCount) {
    shoppingCount.textContent = `${pending} pendiente${pending === 1 ? '' : 's'}`;
  }

  if (state.budget > 0) {
    const ratio = total / state.budget;
    if (ratio >= 1) {
      bar.classList.add('danger');
      remainingBox.classList.add('danger');
      if (shoppingRemaining) shoppingRemaining.classList.add('danger');
    } else if (ratio >= 0.8) {
      bar.classList.add('warning');
      remainingBox.classList.add('warning');
      if (shoppingRemaining) shoppingRemaining.classList.add('warning');
    }
  }

  updateCategoryBudgetWarnings();
}

/** Marca en la cabecera las categorias que se han pasado de su propio limite. */
function updateCategoryBudgetWarnings() {
  if (!state.budgets || Object.keys(state.budgets).length === 0) return;
  const totals = categoryTotals();
  Object.keys(state.budgets).forEach(cat => {
    const cap = state.budgets[cat];
    const spent = totals[cat] || 0;
    const el = document.getElementById(`spentBox_${cat}`);
    if (!el || cap <= 0) return;
    const ratio = spent / cap;
    el.className = 'cat-budget-value';
    if (ratio >= 1) {
      el.classList.add('danger');
      el.title = `${getCategory(cat).label}: excedido por $${(spent - cap).toFixed(2)}`;
    } else if (ratio >= 0.8) {
      el.classList.add('warning');
      el.title = `${getCategory(cat).label}: llevas el ${Math.round(ratio * 100)}%`;
    } else {
      el.title = `${getCategory(cat).label}: $${spent.toFixed(2)} de $${cap.toFixed(2)}`;
    }
  });
}

/**
 * Avisa al cruzar el umbral de presupuesto.
 *
 * El numerador es el TOTAL DE LA LISTA (todo lo añadido, compre o no), no lo
 * gastado: la UI separa PRESUPUESTO de GASTADO y el aviso salta al plan de
 * compra. Por eso solo tiene sentido llamarla desde acciones que cambian ese
 * total —añadir, editar, cambiar cantidad, marcar— y NO desde un guardado o una
 * carga, que dispara un toast sin que el usuario haya hecho nada.
 */
function checkBudgetAlerts() {
  const total = state.products.reduce((sum, p) => sum + (p.price * p.quantity), 0);
  if (state.budget > 0) {
    const ratio = total / state.budget;
    if (ratio >= 1 && ratio < 1.01) {
      showToast(icon('warning') + ' ¡Presupuesto excedido!', 'danger');
      if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
      return;
    } else if (ratio >= 0.8 && ratio < 0.81) {
      showToast(icon('warning') + ' Has usado el 80% del presupuesto', 'warning');
      return;
    }
  }
  // Aviso por categoria: se comprueba el cruce del limite de cada una.
  const totals = categoryTotals();
  Object.keys(state.budgets || {}).forEach(cat => {
    const cap = state.budgets[cat];
    if (cap <= 0) return;
    const ratio = (totals[cat] || 0) / cap;
    if (ratio >= 1 && ratio < 1.01) {
      showToast(icon('warning') + ` ${getCategory(cat).label}: presupuesto de categoría excedido`, 'danger');
      if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
    } else if (ratio >= 0.8 && ratio < 0.81) {
      showToast(icon('warning') + ` ${getCategory(cat).label}: 80% de su presupuesto`, 'warning');
    }
  });
}

// ========== MODO COMPRA ==========
let wakeLock = null;

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch (err) {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  try {
    if (wakeLock && typeof wakeLock.release === 'function') {
      wakeLock.release().catch(() => {});
    }
  } catch (err) { /* ignorar */ }
  wakeLock = null;
}

function toggleSupermarketMode() {
  state.supermarketMode = !state.supermarketMode;
  const on = state.supermarketMode;
  document.body.classList.toggle('supermarket-mode', on);

  const modeBtn = document.getElementById('modeBtn');
  if (modeBtn) {
    modeBtn.setAttribute('aria-pressed', String(on));
    modeBtn.setAttribute('aria-label', on ? 'Salir del modo compra' : 'Modo compra');
    const span = modeBtn.querySelector('span');
    if (span) span.textContent = on ? 'Salir' : 'Modo compra';
    const use = modeBtn.querySelector('use');
    if (use) use.setAttribute('href', on ? '#i-close' : '#i-cart');
  }

  const controls = document.getElementById('controlsPanel');
  if (controls) controls.classList.toggle('hidden', on);
  const suggestions = document.getElementById('suggestionsSection');
  if (suggestions) suggestions.classList.toggle('hidden', on);

  closeRowMenus();
  closeAppMenu();
  syncToggleAria();
  if (on) requestWakeLock(); else releaseWakeLock();
  render();
  if (on) window.scrollTo({ top: 0, behavior: 'auto' });
  showToast(on ? 'Modo compra activado' : 'Modo compra desactivado');
}

// ========== VISTAS ==========
const VIEWS = ['list', 'stats', 'history'];

function switchView(view) {
  document.querySelectorAll('.nav-item').forEach((btn, idx) => {
    const isActive = VIEWS[idx] === view;
    btn.classList.toggle('active', isActive);
    if (isActive) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  });
  
  if (view === 'stats') {
    renderStats();
  } else if (view === 'history') {
    renderHistory();
  }
}

function renderStats() {
  setModalTitle(icon('chart') + ' Gastado vs presupuesto');
  const total = state.products.reduce((sum, p) => sum + (p.price * p.quantity), 0);
  const bought = state.products.filter(p => p.bought).length;
  const pending = state.products.length - bought;
  const budget = state.budget;
  const remaining = budget - total;

  let note = 'Sin presupuesto definido';
  if (budget > 0) {
    note = remaining >= 0
      ? `Te quedan $${remaining.toFixed(2)}`
      : `Excedido por $${Math.abs(remaining).toFixed(2)}`;
  }

  let html = `
    <div class="stats-hero">
      <div class="stats-hero-title">Gastado vs presupuesto</div>
      <div class="stats-hero-amounts">
        <span class="stats-hero-spent">$${total.toFixed(2)}</span>
        <span class="stats-hero-of">de $${budget.toFixed(2)}</span>
      </div>
      <div class="stats-hero-note">${note}</div>
    </div>
    <div class="stat-grid">
      <div class="stat-card-simple">
        <div class="stat-value">${state.products.length}</div>
        <div class="stat-label">Productos</div>
      </div>
      <div class="stat-card-simple">
        <div class="stat-value stat-value-ok">${bought}</div>
        <div class="stat-label">Comprados</div>
      </div>
      <div class="stat-card-simple">
        <div class="stat-value stat-value-warn">${pending}</div>
        <div class="stat-label">Pendientes</div>
      </div>
    </div>
  `;

  const catTotals = {};
  state.products.forEach(p => {
    // Normaliza la clave: antes una categoria desconocida rompia el render del donut.
    const cat = categories[p.category] ? p.category : 'otros';
    if (!catTotals[cat]) catTotals[cat] = { total: 0, products: [] };
    catTotals[cat].total += parseMoney(p.price) * parseQty(p.quantity);
    catTotals[cat].products.push(p);
  });
  const sortedCats = Object.entries(catTotals).sort((a, b) => b[1].total - a[1].total);

  if (total > 0 && sortedCats.length > 0) {
    let gradient = [];
    let currentAngle = 0;
    sortedCats.forEach(([cat, data]) => {
      const percent = (data.total / total) * 100;
      const color = catStyleColor(getCategory(cat));
      gradient.push(`${color} ${currentAngle}% ${currentAngle + percent}%`);
      currentAngle += percent;
    });

    html += `
      <div class="chart-container">
        <div class="donut-chart" style="background: conic-gradient(${gradient.join(', ')});" role="img"
             aria-label="Reparto del gasto por categoría">
          <div class="donut-hole">
            <div class="donut-value">$${total.toFixed(2)}</div>
            <div class="donut-label">Total</div>
          </div>
        </div>
      </div>
      <div class="chart-legend">
    `;

    sortedCats.forEach(([cat, data]) => {
      const info = getCategory(cat);
      const percent = ((data.total / total) * 100).toFixed(1);
      const color = catStyleColor(info);
      html += `
        <div class="legend-item">
          <span class="legend-color" style="background: ${color}"></span>
          <span class="legend-text"><span class="cat-chip" style="color:${color}">${icon(info.icon)}</span> ${escapeHtml(info.label)}</span>
          <span class="legend-value">$${data.total.toFixed(2)} (${percent}%)</span>
        </div>
      `;
    });

    html += '</div>';
  }

  html += '<div class="mt-5"><div class="section-heading">' + icon('layers') + ' Detalle por categoría</div>';

  sortedCats.forEach(([cat, data]) => {
    const info = getCategory(cat);
    const percent = total > 0 ? (data.total / total * 100).toFixed(1) : '0.0';
    const color = catStyleColor(info);

    html += `
      <div class="category-detail">
        <div class="category-header">
          <div class="category-title">
            <span class="cat-title-icon" style="color:${color}">${icon(info.icon)}</span>
            <span>${escapeHtml(info.label)}</span>
          </div>
          <div class="category-total">
            <div class="category-amount">$${data.total.toFixed(2)}</div>
            <div class="category-percent">${percent}% del total</div>
          </div>
        </div>
        ${renderCategoryBudgetBar(cat, data.total)}
        <div class="product-detail-list">
    `;

    data.products.forEach(p => {
      const itemTotal = (parseMoney(p.price) * parseQty(p.quantity)).toFixed(2);
      html += `
        <div class="product-detail-item">
          <div class="product-detail-name ${p.bought ? 'product-detail-bought' : ''}">
            ${p.bought ? icon('check', 'icon-inline') + ' ' : icon('circle', 'icon-inline') + ' '}${escapeHtml(p.name)}
            <span class="product-detail-info">(${parseQty(p.quantity)} × $${parseMoney(p.price).toFixed(2)})</span>
          </div>
          <div class="product-detail-price">$${itemTotal}</div>
        </div>
      `;
    });

    html += '</div></div>';
  });

  if (sortedCats.length === 0) {
    html += '<div class="empty history-empty"><div class="empty-text">No hay datos para mostrar</div></div>';
  }

  html += '</div>';

  document.getElementById('modalContent').innerHTML = html;
  document.getElementById('statsModal').classList.add('active');
}

/** Barra de limite por categoria, o nada si esa categoria no tiene presupuesto. */
function renderCategoryBudgetBar(cat, spent) {
  const cap = state.budgets[cat];
  if (!cap || cap <= 0) return '';
  const ratio = spent / cap;
  const cls = ratio >= 1 ? 'danger' : ratio >= 0.8 ? 'warning' : '';
  const pct = Math.min(100, Math.round(ratio * 100));
  return `
    <div class="cat-budget">
      <div class="cat-budget-head">
        <span>Límite ${getCategory(cat).label}</span>
        <span class="cat-budget-value ${cls}">$${spent.toFixed(2)} / $${cap.toFixed(2)}</span>
      </div>
      <div class="cat-budget-track">
        <div class="cat-budget-fill ${cls}" style="width: ${pct}%"></div>
      </div>
    </div>
  `;
}

/** Nombre del mes y año para agrupar el historial. */
function formatMonthLong(dateStr) {
  if (!isValidDate(dateStr)) return dateStr;
  const s = new Date(dateStr + 'T12:00:00').toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function renderHistory() {
  setModalTitle(icon('history') + ' Historial');

  const today = getLocalDate();
  const keys = Object.keys(localStorage)
    .filter(k => k.startsWith('compralist_'))
    .filter(k => {
      const dateStr = k.replace('compralist_', '');
      return isValidDate(dateStr) && dateStr <= today;
    })
    .sort()
    .reverse();

  let html = '';

  if (keys.length === 0) {
    html = `
      <div class="empty history-empty">
        <div class="empty-icon"><svg class="icon icon-xl" aria-hidden="true"><use href="#i-history"/></svg></div>
        <div class="empty-title">No tienes listas guardadas aún</div>
        <p class="empty-text">Las listas que crees aparecerán aquí</p>
      </div>
    `;
  } else {
    html = `
      <div class="stat-grid" style="grid-template-columns: 1fr; margin-bottom: 16px;">
        <div class="stat-card-simple">
          <div class="stat-value">${keys.length}</div>
          <div class="stat-label">Listas guardadas</div>
        </div>
      </div>
      <div>
    `;

    const months = new Map();

    keys.forEach(key => {
      const date = key.replace('compralist_', '');
      const rawData = localStorage.getItem(key);
      const data = safeParse(rawData, null);
      if (!data || typeof data !== 'object') return;

      const products = Array.isArray(data.products) ? normalizeProducts(data.products) : [];
      const budget = parseMoney(data.budget);
      const catBudgets = normalizeBudgets(data.budgets);
      const budgetsTotal = Object.values(catBudgets).reduce((a, b) => a + b, 0);
      const capLabel = budgetsTotal > 0
        ? `Límites: $${budgetsTotal.toFixed(2)}`
        : `Presupuesto: $${budget.toFixed(2)}`;

      const total = products.reduce((sum, p) => sum + (p.price * p.quantity), 0);
      const isToday = date === today;
      const longDate = formatDateLong(date);

      const item = `
        <div class="history-item">
          <div class="history-info" role="button" tabindex="0"
               onclick="loadHistory('${date}')"
               onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();loadHistory('${date}')}"
               aria-label="Cargar la lista del ${longDate}">
            <div class="history-date">${isToday ? icon('pin', 'icon-inline') + ' ' : ''}${longDate}</div>
            <div class="history-meta">${products.length} productos · ${capLabel} · Total $${total.toFixed(2)}</div>
          </div>
          <div class="history-actions">
            <div class="history-amount" role="button" tabindex="0"
                 onclick="loadHistory('${date}')"
                 onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();loadHistory('${date}')}"
                 aria-label="Cargar la lista del ${longDate}">$${total.toFixed(2)}</div>
            <button class="history-repeat" type="button" onclick="repeatHistory('${date}', event)"
                    title="Repetir compra" aria-label="Repetir la compra del ${longDate}">
              <svg class="icon" aria-hidden="true"><use href="#i-refresh"/></svg>
            </button>
            <button class="history-delete" type="button" onclick="deleteHistory('${date}', event)"
                    title="Eliminar lista" aria-label="Eliminar la lista del ${longDate}">
              <svg class="icon" aria-hidden="true"><use href="#i-trash"/></svg>
            </button>
          </div>
        </div>
      `;

      const month = date.slice(0, 7);
      if (!months.has(month)) months.set(month, []);
      months.get(month).push(item);
    });

    months.forEach((items, month) => {
      html += `
        <div class="history-month">
          <div class="history-month-title">${formatMonthLong(month + '-01')}</div>
          <div class="history-list">${items.join('')}</div>
        </div>
      `;
    });

    html += '</div>';
  }

  document.getElementById('modalContent').innerHTML = html;
  document.getElementById('statsModal').classList.add('active');
}

/**
 * Copia los productos de una lista antigua a la lista de hoy con IDs nuevos,
 * para repetir la compra. Se puede deshacer.
 */
function repeatHistory(date, event) {
  if (event) event.stopPropagation();
  if (!isValidDate(date)) return;
  const raw = localStorage.getItem(`compralist_${date}`);
  const data = safeParse(raw, null);
  if (!data || typeof data !== 'object') {
    showToast('No se pudo leer esa lista', 'danger');
    return;
  }
  const source = normalizeProducts(data.products);
  if (source.length === 0) {
    showToast('Esa lista está vacía', 'warning');
    return;
  }

  const today = getLocalDate();
  const todayKey = `compralist_${today}`;
  const prevRawToday = localStorage.getItem(todayKey);
  const prevState = {
    date: state.date,
    products: JSON.parse(JSON.stringify(state.products)),
    budget: state.budget,
    budgets: JSON.parse(JSON.stringify(state.budgets))
  };
  const todayData = safeParse(prevRawToday, null);

  state.date = today;
  state.budget = todayData && typeof todayData === 'object' ? parseMoney(todayData.budget) : 0;
  state.budgets = todayData && typeof todayData === 'object' ? normalizeBudgets(todayData.budgets) : {};
  state.products = source.map(p => ({
    id: nextId(),
    name: p.name.slice(0, 120),
    price: parseMoney(p.price),
    quantity: parseQty(p.quantity),
    category: normalizeCategory(p.category),
    bought: false,
    photoId: p.photoId || peekPhotoRef(p.name)
  }));
  suggestionsExpanded = false;
  saveData();
  syncConfigInputs();
  closeModal();
  switchView('list');
  showToast('Compra repetida en la lista de hoy', 'success', () => {
    if (prevRawToday == null) localStorage.removeItem(todayKey);
    else localStorage.setItem(todayKey, prevRawToday);
    state.date = prevState.date;
    state.products = prevState.products;
    state.budget = prevState.budget;
    state.budgets = prevState.budgets;
    suggestionsExpanded = state.products.length === 0;
    syncConfigInputs();
    render();
    renderSuggestions();
    switchView('list');
    showToast('Compra restaurada');
  });
}

function loadHistory(date) {
  if (!isValidDate(date)) return;
  state.date = date;
  loadData();
  closeModal();
  showToast('Lista cargada correctamente');
  switchView('list');
}

/** Elimina una lista del historial con opción de deshacer. */
function deleteHistory(date, event) {
  if (event) event.stopPropagation();
  const key = `compralist_${date}`;
  const raw = localStorage.getItem(key);
  if (raw == null) return;
  localStorage.removeItem(key);
  renderHistory();
  showToast(`Lista del ${formatDateLong(date)} eliminada`, 'warning', () => {
    localStorage.setItem(key, raw);
    renderHistory();
    showToast('Lista restaurada');
  });
}

// ========== MENÚ, AYUDA Y ELEMENTOS PLEGABLES ==========
function toggleAppMenu(event) {
  if (event) event.stopPropagation();
  const menu = document.getElementById('appMenu');
  const btn = document.getElementById('menuBtn');
  if (!menu) return;
  const open = menu.classList.contains('hidden');
  if (open) closeRowMenus();
  menu.classList.toggle('hidden', !open);
  if (btn) btn.setAttribute('aria-expanded', String(open));
}

function closeAppMenu() {
  const menu = document.getElementById('appMenu');
  const btn = document.getElementById('menuBtn');
  if (menu) menu.classList.add('hidden');
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function closeRowMenus(exceptId) {
  document.querySelectorAll('.row-menu').forEach(m => {
    if (exceptId && m.id === 'rowMenu_' + exceptId) return;
    m.classList.add('hidden');
    const btn = m.parentElement && m.parentElement.querySelector('.row-menu-btn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  });
}

function toggleRowMenu(event, id) {
  if (event) event.stopPropagation();
  const menu = document.getElementById('rowMenu_' + id);
  if (!menu) return;
  const open = menu.classList.contains('hidden');
  closeRowMenus(open ? id : null);
  menu.classList.toggle('hidden', !open);
  const btn = menu.parentElement && menu.parentElement.querySelector('.row-menu-btn');
  if (btn) btn.setAttribute('aria-expanded', String(open));
}

function handleGlobalClick(e) {
  if (!e.target.closest('.menu-wrap')) closeAppMenu();
  if (!e.target.closest('.row-menu-wrap')) closeRowMenus();
  if (!e.target.closest('.quick-add-name')) closeAutocomplete();
}

function openHelp() {
  closeAppMenu();
  startTour();
}

function toggleAddDetails() {
  const details = document.getElementById('addDetails');
  const btn = document.getElementById('detailsToggle');
  if (!details) return;
  const open = details.classList.contains('hidden');
  details.classList.toggle('hidden', !open);
  if (btn) btn.setAttribute('aria-expanded', String(open));
}

function focusProductName() {
  const input = document.getElementById('productName');
  if (!input) return;
  input.scrollIntoView({ block: 'center', behavior: 'smooth' });
  input.focus();
}

// ========== MODALES ==========
function openConfig() {
  updateSuggestionsBadges();
  renderCategoryBudgetFields();
  syncConfigInputs();
  renderQuarantine();
  document.getElementById('configModal').classList.add('active');
}

function closeModal(e) {
  if (!e || e.target.classList.contains('modal') || e.target.classList.contains('close-btn') ||
      (e.target.closest && e.target.closest('.close-btn'))) {
    const photoModal = document.getElementById('photoModal');
    if (photoModal && photoModal.classList.contains('active')) resetPhotoForm();
    const editModal = document.getElementById('editModal');
    if (editModal && editModal.classList.contains('active')) resetEditPhotoForm();
    document.querySelectorAll('.modal').forEach(m => m.classList.remove('active'));
    closeAppMenu();
    closeRowMenus();
  }
}

// ========== COMPARTIR ==========

/** Texto plano de la lista actual, listo para WhatsApp/SMS/correo. */
function buildShareText() {
  const lines = [];
  lines.push(`CompraLIST · ${formatDateLong(state.date)}`);
  lines.push('');
  if (state.products.length === 0) {
    lines.push('(lista vacía)');
  } else {
    state.products.forEach(p => {
      const cat = getCategory(p.category);
      const mark = p.bought ? 'x' : ' ';
      const qty = p.quantity > 1 ? ` x${p.quantity}` : '';
      const price = p.price > 0 ? ` — $${(p.price * p.quantity).toFixed(2)}` : '';
      lines.push(`[${mark}] ${p.name}${qty} (${cat.label})${price}`);
    });
  }
  const total = state.products.reduce((sum, p) => sum + (p.price * p.quantity), 0);
  const bought = state.products.filter(p => p.bought).length;
  lines.push('');
  lines.push(`${bought} de ${state.products.length} comprados`);
  if (total > 0) lines.push(`Total: $${total.toFixed(2)}`);
  if (state.budget > 0) lines.push(`Presupuesto: $${state.budget.toFixed(2)}`);
  return lines.join('\n');
}

function shareList() {
  const text = buildShareText();
  const title = `Lista de compras · ${formatDateLong(state.date)}`;

  if (navigator.share) {
    navigator.share({ title, text }).catch(err => {
      if (err && err.name === 'AbortError') return;
      copyToClipboard(text);
    });
    return;
  }
  copyToClipboard(text);
}

function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text)
      .then(() => showToast('Lista copiada al portapapeles', 'success'))
      .catch(() => legacyCopy(text));
    return;
  }
  legacyCopy(text);
}

function legacyCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
  document.body.removeChild(ta);
  showToast(ok ? 'Lista copiada al portapapeles' : 'No se pudo copiar; usa Exportar', ok ? 'success' : 'danger');
}

// ========== EXPORT/IMPORT ==========
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('No se pudo leer la foto'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64, type) {
  const bin = atob(String(base64 || ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: type || 'image/jpeg' });
}

async function exportData() {
  const data = {
    exportDate: new Date().toISOString(),
    app: 'CompraLIST Pro',
    version: 3,
    suggestions: state.suggestions,
    lists: {},
    photos: {},
    refs: {}
  };
  
  // Solo claves de lista con fecha, y sin dejar que un payload roto tumbe la exportacion.
  Object.keys(localStorage).forEach(key => {
    const match = key.match(LIST_KEY_RE);
    if (!match || !isValidDate(match[1])) return;
    const parsed = safeParse(localStorage.getItem(key), null);
    if (parsed) data.lists[key] = parsed;
  });

  // Las referencias por nombre tambien viajan para que los productos nuevos
  // sigan heredando la foto despues de importar.
  photoRefs.forEach((photoId, name) => {
    if (name && photoId) data.refs[name] = photoId;
  });

  // Solo las fotos que usan las listas o las referencias exportadas, en base64
  // para que el JSON siga siendo un unico archivo portable.
  const ids = new Set();
  Object.values(data.lists).forEach((list) => {
    if (!list || !Array.isArray(list.products)) return;
    list.products.forEach((p) => {
      if (p && p.photoId) ids.add(String(p.photoId));
    });
  });
  Object.values(data.refs).forEach((photoId) => {
    if (photoId) ids.add(String(photoId));
  });
  for (const id of ids) {
    const rec = await getPhotoRecord(id).catch(() => null);
    if (!rec || !rec.blob) continue;
    try {
      const entry = { type: rec.type || rec.blob.type || 'image/jpeg', data: await blobToBase64(rec.blob) };
      if (rec.thumb) entry.thumb = await blobToBase64(rec.thumb);
      data.photos[id] = entry;
    } catch (err) {
      console.warn('No se pudo exportar la foto', id, err);
    }
  }
  
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `compralist_backup_${getLocalDate()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  
  showToast('Datos exportados');
}

async function importBackupPhotos(rawPhotos) {
  if (!rawPhotos || typeof rawPhotos !== 'object') return 0;
  const db = await openPhotoDb();
  if (!db) return 0;
  let saved = 0;
  for (const [id, value] of Object.entries(rawPhotos)) {
    if (!id || typeof id !== 'string' || !value || typeof value !== 'object' || typeof value.data !== 'string') continue;
    try {
      const blob = base64ToBlob(value.data, value.type);
      const thumb = typeof value.thumb === 'string' && value.thumb
        ? base64ToBlob(value.thumb, value.type)
        : blob;
      const record = {
        id: id.slice(0, 80),
        blob,
        thumb,
        type: value.type || blob.type || 'image/jpeg',
        size: blob.size,
        createdAt: Date.now()
      };
      await photoDbPut(PHOTO_STORE, record);
      photoRecords.set(record.id, record);
      saved++;
    } catch (err) {
      console.warn('No se pudo importar la foto', id, err);
    }
  }
  return saved;
}

function importData() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';
  input.onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      const data = safeParse(event.target.result, null);
      if (!data || typeof data !== 'object') {
        showToast('El archivo no es un JSON válido', 'danger');
        return;
      }
      if (data.app && data.app !== 'CompraLIST Pro') {
        showToast('El archivo no pertenece a CompraLIST', 'warning');
        return;
      }

      if (Array.isArray(data.suggestions)) {
        state.suggestions = normalizeSuggestions(data.suggestions);
        saveSuggestions();
      }

      let photosSaved = 0;
      if (data.photos && typeof data.photos === 'object') {
        try {
          photosSaved = await importBackupPhotos(data.photos);
        } catch (err) {
          console.warn('No se pudieron importar las fotos', err);
        }
      }

      if (data.refs && typeof data.refs === 'object') {
        const importedPhotos = data.photos && typeof data.photos === 'object' ? data.photos : {};
        for (const [refName, refPhotoId] of Object.entries(data.refs)) {
          if (typeof refName !== 'string' || typeof refPhotoId !== 'string') continue;
          if (!importedPhotos[refPhotoId] && !photoRecords.has(refPhotoId)) continue;
          await setPhotoReference(refName, refPhotoId).catch(() => {});
        }
      }
      
      let count = 0;
      if (data.lists && typeof data.lists === 'object') {
        for (const [key, value] of Object.entries(data.lists)) {
          // Solo se aceptan claves con fecha valida: un backup manipulado no debe
          // poder sembrar preferences (por ejemplo compralist_dark).
          const match = key.match(LIST_KEY_RE);
          if (!match || !isValidDate(match[1])) continue;
          if (!value || typeof value !== 'object') continue;
          const products = normalizeProducts(value.products);
          const normalized = {
            products,
            budget: parseMoney(value.budget),
            budgets: normalizeBudgets(value.budgets),
            date: match[1]
          };
          localStorage.setItem(key, JSON.stringify(normalized));
          // Restaurar la referencia por nombre para que los productos nuevos la hereden.
          for (const product of products) {
            if (product.photoId) {
              await setPhotoReference(product.name, product.photoId).catch(() => {});
            }
          }
          count++;
        }
      }
      loadData();
      if (photosSaved > 0) hydratePhotoThumbs();
      showToast(count > 0 ? `${count} lista(s) importada(s)` : 'No había listas válidas en el archivo', count > 0 ? 'success' : 'warning');
    };
    reader.readAsText(file);
  };
  input.click();
}

// ========== AUTOCOMPLETAR ==========
let acItems = [];
let acIndex = -1;

/** Productos que más veces aparecen en el historial, con su último precio. */
function collectFrequentProducts(limit = 20) {
  const found = new Map();
  const keys = Object.keys(localStorage)
    .filter(k => LIST_KEY_RE.test(k))
    .filter(k => isValidDate(k.match(LIST_KEY_RE)[1]))
    .sort()
    .reverse();
  keys.forEach(k => {
    const data = safeParse(localStorage.getItem(k), null);
    if (!data || !Array.isArray(data.products)) return;
    data.products.forEach(p => {
      if (!p || !p.name) return;
      const name = String(p.name).trim();
      if (!name) return;
      const key = name.toLowerCase();
      if (!found.has(key)) {
        found.set(key, {
          name: name.slice(0, 120),
          price: parseMoney(p.price),
          category: normalizeCategory(p.category),
          count: 0
        });
      }
      found.get(key).count++;
    });
  });
  return [...found.values()].sort((a, b) => b.count - a.count).slice(0, limit);
}

function getAutocompleteItems(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const out = [];
  const seen = new Set();

  state.suggestions.forEach(s => {
    const key = s.name.toLowerCase();
    if (key.includes(q) && !seen.has(key)) {
      seen.add(key);
      out.push({ name: s.name, price: parseMoney(s.price), category: normalizeCategory(s.category), source: 'sugerencia' });
    }
  });

  collectFrequentProducts(30).forEach(p => {
    const key = p.name.toLowerCase();
    if (key.includes(q) && !seen.has(key)) {
      seen.add(key);
      out.push({ name: p.name, price: p.price, category: p.category, source: 'frecuente' });
    }
  });

  out.sort((a, b) => {
    const aStart = a.name.toLowerCase().startsWith(q) ? 0 : 1;
    const bStart = b.name.toLowerCase().startsWith(q) ? 0 : 1;
    return aStart - bStart;
  });
  return out.slice(0, 8);
}

function renderAutocomplete(items) {
  const list = document.getElementById('autocompleteList');
  const input = document.getElementById('productName');
  if (!list || !input) return;
  acItems = items;
  acIndex = -1;
  if (!items.length) {
    list.innerHTML = '';
    list.classList.add('hidden');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    return;
  }
  list.innerHTML = items.map((item, i) => `
    <button type="button" class="autocomplete-item" role="option" id="acOpt_${i}" data-index="${i}"
            onmousedown="event.preventDefault()" onclick="selectAutocompleteItem(${i})">
      <span class="auto-name">${escapeHtml(item.name)}</span>
      <span class="auto-meta">
        <span class="auto-tag">${item.source}</span>
        <span>$${item.price.toFixed(2)}</span>
      </span>
    </button>
  `).join('');
  list.classList.remove('hidden');
  input.setAttribute('aria-expanded', 'true');
  updateAutocompleteActive();
}

function updateAutocompleteActive() {
  const list = document.getElementById('autocompleteList');
  const input = document.getElementById('productName');
  if (!list) return;
  list.querySelectorAll('.autocomplete-item').forEach((el, i) => {
    const active = i === acIndex;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', String(active));
    if (active) el.scrollIntoView({ block: 'nearest' });
  });
  if (input) {
    if (acIndex >= 0) input.setAttribute('aria-activedescendant', 'acOpt_' + acIndex);
    else input.removeAttribute('aria-activedescendant');
  }
}

function moveAutocomplete(delta) {
  const input = document.getElementById('productName');
  if (!input) return;
  if (!acItems.length) {
    const items = getAutocompleteItems(input.value);
    if (items.length) renderAutocomplete(items);
  }
  if (!acItems.length) return;
  acIndex = (acIndex + delta + acItems.length) % acItems.length;
  if (acIndex < 0) acIndex += acItems.length;
  updateAutocompleteActive();
}

function closeAutocomplete() {
  const list = document.getElementById('autocompleteList');
  const input = document.getElementById('productName');
  if (list) {
    list.innerHTML = '';
    list.classList.add('hidden');
  }
  if (input) {
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }
  acItems = [];
  acIndex = -1;
}

function selectAutocompleteItem(index) {
  const item = acItems[index];
  if (!item) return;
  const nameInput = document.getElementById('productName');
  const priceInput = document.getElementById('productPrice');
  const catInput = document.getElementById('productCategory');
  if (nameInput) nameInput.value = item.name;
  if (priceInput) priceInput.value = String(item.price);
  if (catInput) catInput.value = normalizeCategory(item.category);
  closeAutocomplete();
  addProduct();
}

function setupProductInput() {
  const nameInput = document.getElementById('productName');
  const priceInput = document.getElementById('productPrice');

  if (nameInput) {
    nameInput.addEventListener('input', () => {
      renderAutocomplete(getAutocompleteItems(nameInput.value));
    });
    nameInput.addEventListener('focus', () => {
      if (nameInput.value.trim()) renderAutocomplete(getAutocompleteItems(nameInput.value));
    });
    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveAutocomplete(1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveAutocomplete(-1);
      } else if (e.key === 'Escape') {
        const list = document.getElementById('autocompleteList');
        if (list && !list.classList.contains('hidden')) {
          e.stopPropagation();
          closeAutocomplete();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (acIndex >= 0 && acItems[acIndex]) selectAutocompleteItem(acIndex);
        else {
          closeAutocomplete();
          addProduct();
        }
      }
    });
  }

  if (priceInput) {
    priceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addProduct();
      }
    });
  }
}

// ========== AÑADIR CON FOTO ==========
// ========== FOTOS DE REFERENCIA (IndexedDB) ==========
// Las fotos viven en IndexedDB. El producto solo guarda `photoId` en el JSON de
// localStorage; la referencia por nombre normalizado permite heredar la foto y
// comparar la version anterior con una nueva captura.
const PHOTO_DB_NAME = 'compralist_photos';
const PHOTO_DB_VERSION = 1;
const PHOTO_STORE = 'photos';
const PHOTO_REFS = 'refs';
const PHOTO_MAX_DIM = 1600;
const PHOTO_THUMB_DIM = 160;
const PHOTO_QUOTA_MSG = 'No se pudo guardar la foto: revisa el espacio del dispositivo';

let photoDbPromise = null;
let photosReady = Promise.resolve();
const photoRecords = new Map();
const photoThumbUrls = new Map();
const photoBlobUrls = new Map();
const photoRefs = new Map();

let photoObjectUrl = null;
let photoNewData = null;
let photoProcessPromise = null;
let photoRefId = null;
let editPhotoState = {
  newData: null,
  remove: false,
  processPromise: null,
  existingId: null,
  existingFromRef: false,
  newUrl: null
};

function openPhotoDb() {
  if (photoDbPromise) return photoDbPromise;
  photoDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible'));
      return;
    }
    const req = indexedDB.open(PHOTO_DB_NAME, PHOTO_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PHOTO_STORE)) db.createObjectStore(PHOTO_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(PHOTO_REFS)) db.createObjectStore(PHOTO_REFS, { keyPath: 'name' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB error'));
    req.onblocked = () => reject(new Error('IndexedDB bloqueada'));
  }).catch((err) => {
    console.warn('IndexedDB no disponible para fotos:', err);
    return null;
  });
  return photoDbPromise;
}

function photoTx(store, mode, fn) {
  return openPhotoDb().then((db) => new Promise((resolve, reject) => {
    if (!db) { resolve(null); return; }
    try {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error || new Error('Error de IndexedDB'));
      tx.onabort = () => reject(tx.error || new Error('Transaccion de IndexedDB abortada'));
    } catch (err) {
      reject(err);
    }
  }));
}

function photoDbGet(store, key) {
  return photoTx(store, 'readonly', (s) => s.get(key));
}

function photoDbGetAll(store) {
  return photoTx(store, 'readonly', (s) => s.getAll());
}

function photoDbPut(store, value) {
  return photoTx(store, 'readwrite', (s) => s.put(value));
}

function photoDbDelete(store, key) {
  return photoTx(store, 'readwrite', (s) => s.delete(key));
}

function normalizePhotoName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function peekPhotoRef(name) {
  const key = normalizePhotoName(name);
  return key ? (photoRefs.get(key) || null) : null;
}

async function setPhotoReference(name, photoId) {
  const key = normalizePhotoName(name);
  if (!key || !photoId) return;
  photoRefs.set(key, photoId);
  try {
    await photoDbPut(PHOTO_REFS, { name: key, photoId, updatedAt: Date.now() });
  } catch (err) {
    console.warn('No se pudo guardar la referencia de foto', err);
  }
}

async function removePhotoReference(name) {
  const key = normalizePhotoName(name);
  if (!key) return;
  const previous = photoRefs.get(key) || null;
  photoRefs.delete(key);
  try {
    await photoDbDelete(PHOTO_REFS, key);
  } catch (err) {
    console.warn('No se pudo quitar la referencia de foto', err);
  }
  if (previous) cleanupPhotoIfUnused(previous);
}

async function cleanupPhotoIfUnused(photoId) {
  if (!photoId) return;
  if ([...photoRefs.values()].includes(photoId)) return;
  for (const key of Object.keys(localStorage)) {
    if (!LIST_KEY_RE.test(key)) continue;
    const data = safeParse(localStorage.getItem(key), null);
    if (data && Array.isArray(data.products) && data.products.some((p) => p && p.photoId === photoId)) return;
  }
  revokePhotoUrls(photoId);
  try {
    await photoDbDelete(PHOTO_STORE, photoId);
  } catch (err) {
    console.warn('No se pudo borrar la foto', err);
  }
}

function revokePhotoUrls(photoId) {
  if (photoThumbUrls.has(photoId)) {
    URL.revokeObjectURL(photoThumbUrls.get(photoId));
    photoThumbUrls.delete(photoId);
  }
  if (photoBlobUrls.has(photoId)) {
    URL.revokeObjectURL(photoBlobUrls.get(photoId));
    photoBlobUrls.delete(photoId);
  }
  photoRecords.delete(photoId);
}

async function initPhotos() {
  const db = await openPhotoDb();
  if (!db) return;
  try {
    const refs = await photoDbGetAll(PHOTO_REFS);
    (refs || []).forEach((ref) => {
      if (ref && ref.name && ref.photoId) photoRefs.set(ref.name, ref.photoId);
    });
  } catch (err) {
    console.warn('No se pudieron cargar las referencias de foto', err);
  }
  hydratePhotoThumbs();
}

function loadPhotoImage(file) {
  return new Promise((resolve, reject) => {
    const fallback = () => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Imagen no valida')); };
      img.src = url;
    };
    if (typeof createImageBitmap === 'function') {
      createImageBitmap(file).then(resolve).catch(fallback);
    } else {
      fallback();
    }
  });
}

function drawPhotoCanvas(source, sw, sh, maxDim) {
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);
  return canvas;
}

function canvasToBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    if (!canvas.toBlob) {
      reject(new Error('Canvas no disponible'));
      return;
    }
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('No se pudo convertir la foto'));
    }, 'image/jpeg', quality);
  });
}

async function processPhotoFile(file) {
  const source = await loadPhotoImage(file);
  const sw = source.width || source.naturalWidth || 0;
  const sh = source.height || source.naturalHeight || 0;
  if (!sw || !sh) throw new Error('Imagen sin dimensiones');
  const fullCanvas = drawPhotoCanvas(source, sw, sh, Math.min(PHOTO_MAX_DIM, Math.max(sw, sh)));
  const thumbCanvas = drawPhotoCanvas(source, sw, sh, Math.min(PHOTO_THUMB_DIM, Math.max(sw, sh)));
  const blob = await canvasToBlob(fullCanvas, 0.82);
  const thumb = await canvasToBlob(thumbCanvas, 0.72);
  if (typeof source.close === 'function') source.close();
  return {
    blob,
    thumb,
    type: blob.type || 'image/jpeg',
    size: blob.size,
    width: fullCanvas.width,
    height: fullCanvas.height
  };
}

async function savePhotoRecord(processed) {
  const db = await openPhotoDb();
  if (!db) throw new Error('IndexedDB no disponible');
  const id = 'ph_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const record = {
    id,
    blob: processed.blob,
    thumb: processed.thumb,
    type: processed.type || 'image/jpeg',
    size: processed.size || processed.blob.size,
    createdAt: Date.now()
  };
  await photoDbPut(PHOTO_STORE, record);
  photoRecords.set(id, record);
  return id;
}

async function getPhotoRecord(id) {
  if (!id) return null;
  if (photoRecords.has(id)) return photoRecords.get(id);
  const record = await photoDbGet(PHOTO_STORE, id);
  if (record) photoRecords.set(id, record);
  return record || null;
}

async function getPhotoThumbUrl(id) {
  if (photoThumbUrls.has(id)) return photoThumbUrls.get(id);
  const record = await getPhotoRecord(id);
  if (!record || !record.thumb) return null;
  const url = URL.createObjectURL(record.thumb);
  photoThumbUrls.set(id, url);
  return url;
}

async function getPhotoBlobUrl(id) {
  if (photoBlobUrls.has(id)) return photoBlobUrls.get(id);
  const record = await getPhotoRecord(id);
  if (!record || !record.blob) return null;
  const url = URL.createObjectURL(record.blob);
  photoBlobUrls.set(id, url);
  return url;
}

async function hydratePhotoThumbs() {
  const els = Array.from(document.querySelectorAll('.photo-thumb[data-photo-id]'));
  for (const el of els) {
    const id = el.dataset.photoId;
    const url = await getPhotoThumbUrl(id).catch(() => null);
    if (!el.isConnected) continue;
    if (!url) {
      el.classList.add('hidden');
      continue;
    }
    const img = el.querySelector('img');
    if (img) {
      img.src = url;
      img.classList.remove('hidden');
    }
    el.classList.remove('hidden');
  }
}

async function openPhotoViewer(productId) {
  const product = state.products.find((p) => p.id === productId);
  if (!product || !product.photoId) return;
  const url = await getPhotoBlobUrl(product.photoId).catch(() => null);
  if (!url) {
    showToast('La foto ya no está disponible', 'warning');
    return;
  }
  const img = document.getElementById('photoViewerImg');
  if (img) {
    img.src = url;
    img.alt = `Foto de ${product.name}`;
  }
  const title = document.getElementById('photoViewerTitle');
  if (title) title.textContent = product.name;
  const caption = document.getElementById('photoViewerCaption');
  if (caption) {
    caption.textContent = `Referencia guardada · ${parseQty(product.quantity)} × $${parseMoney(product.price).toFixed(2)}`;
  }
  document.getElementById('photoViewerModal').classList.add('active');
}

// ========== AÑADIR CON FOTO ==========
function setupPhotoInputs() {
  const nameInput = document.getElementById('photoName');
  if (nameInput) nameInput.addEventListener('input', refreshPhotoReference);
}

function updatePhotoHint() {
  const hint = document.getElementById('photoHint');
  if (!hint) return;
  if (photoNewData && photoRefId) {
    hint.textContent = 'Compara la referencia guardada con la nueva foto y pulsa Añadir para actualizarla.';
  } else if (photoNewData) {
    hint.textContent = 'Foto lista. Escribe el nombre y el precio; se guardará como referencia.';
  } else if (photoRefId) {
    hint.textContent = 'Este producto ya tiene foto guardada. Toma otra para compararla o añade sin cambiar.';
  } else {
    hint.textContent = 'Haz una foto y escribe abajo el nombre y el precio. La foto se guarda como referencia del producto.';
  }
}

/** Revoca la URL temporal de la foto nueva y deja el preview listo para otra captura. */
function clearPhotoPreview() {
  if (photoObjectUrl) {
    URL.revokeObjectURL(photoObjectUrl);
    photoObjectUrl = null;
  }
  photoNewData = null;
  photoProcessPromise = null;
  const img = document.getElementById('photoPreview');
  if (img) img.removeAttribute('src');
  const wrap = document.getElementById('photoPreviewWrap');
  if (wrap) wrap.classList.add('hidden');
  const label = document.getElementById('photoPickLabel');
  if (label) label.textContent = 'Tomar foto';
  updatePhotoHint();
}

function clearPhotoReferencePreview() {
  photoRefId = null;
  const img = document.getElementById('photoRefImg');
  if (img) img.removeAttribute('src');
  const wrap = document.getElementById('photoRefWrap');
  if (wrap) wrap.classList.add('hidden');
}

async function refreshPhotoReference() {
  const nameEl = document.getElementById('photoName');
  if (!nameEl) return;
  const refId = peekPhotoRef(nameEl.value);
  if (!refId) {
    clearPhotoReferencePreview();
    updatePhotoHint();
    return;
  }
  const url = await getPhotoBlobUrl(refId).catch(() => null);
  if (peekPhotoRef(nameEl.value) !== refId) return;
  if (!url) {
    clearPhotoReferencePreview();
    updatePhotoHint();
    return;
  }
  photoRefId = refId;
  const img = document.getElementById('photoRefImg');
  if (img) img.src = url;
  const wrap = document.getElementById('photoRefWrap');
  if (wrap) wrap.classList.remove('hidden');
  updatePhotoHint();
}

/** Deja el modal como recién abierto: sin foto, campos vacíos y categoría por defecto. */
function resetPhotoForm() {
  clearPhotoPreview();
  clearPhotoReferencePreview();
  updatePhotoHint();
  ['photoName', 'photoPrice'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const input = document.getElementById('photoInput');
  if (input) input.value = '';
  const cat = document.getElementById('photoCategory');
  if (cat) cat.value = 'alimentos';
}

function openPhotoModal() {
  closeAppMenu();
  resetPhotoForm();
  const modal = document.getElementById('photoModal');
  if (modal) modal.classList.add('active');
}

/** Procesa la captura, muestra la miniatura y prepara la comparación con la referencia. */
function handlePhotoSelected(event) {
  const input = event.target;
  const file = input && input.files && input.files[0];
  if (!file) return;
  if (file.type && !file.type.startsWith('image/')) {
    showToast('Selecciona una imagen', 'warning');
    input.value = '';
    return;
  }
  clearPhotoPreview();
  const label = document.getElementById('photoPickLabel');
  if (label) label.textContent = 'Procesando foto…';
  const hint = document.getElementById('photoHint');
  if (hint) hint.textContent = 'Procesando foto…';
  photoProcessPromise = processPhotoFile(file).then((processed) => {
    photoNewData = processed;
    if (photoObjectUrl) URL.revokeObjectURL(photoObjectUrl);
    photoObjectUrl = URL.createObjectURL(processed.blob);
    const img = document.getElementById('photoPreview');
    if (img) img.src = photoObjectUrl;
    const wrap = document.getElementById('photoPreviewWrap');
    if (wrap) wrap.classList.remove('hidden');
    const lbl = document.getElementById('photoPickLabel');
    if (lbl) lbl.textContent = 'Cambiar foto';
    updatePhotoHint();
    if (input) input.value = '';
    const name = document.getElementById('photoName');
    if (name) name.focus();
  }).catch((err) => {
    console.error('No se pudo procesar la foto', err);
    const lbl = document.getElementById('photoPickLabel');
    if (lbl) lbl.textContent = 'Tomar foto';
    showToast('No se pudo leer la foto', 'warning');
    if (input) input.value = '';
    updatePhotoHint();
  });
}

async function confirmPhotoProduct() {
  const nameEl = document.getElementById('photoName');
  const priceEl = document.getElementById('photoPrice');
  const catEl = document.getElementById('photoCategory');
  const name = nameEl.value.trim().slice(0, 120);
  const rawPrice = priceEl.value;
  const price = parseMoney(rawPrice);
  const category = normalizeCategory(catEl.value);
  if (!name) {
    showToast('Escribe el nombre del producto', 'warning');
    nameEl.focus();
    return;
  }

  const previousRef = peekPhotoRef(name);
  let photoId = null;
  try {
    if (photoProcessPromise) await photoProcessPromise;
    if (photoNewData) {
      photoId = await savePhotoRecord(photoNewData);
      await setPhotoReference(name, photoId);
    } else {
      photoId = previousRef;
    }
  } catch (err) {
    console.error('No se pudo guardar la foto', err);
    showToast(PHOTO_QUOTA_MSG, 'danger');
    return;
  }

  const savedNewPhoto = !!photoNewData;
  createProduct(name, price, category, photoId);
  closeModal();
  if (savedNewPhoto && previousRef && previousRef !== photoId) {
    cleanupPhotoIfUnused(previousRef).catch(() => {});
  }
  if (String(rawPrice).trim() !== '' && price === 0) {
    showToast('Precio no válido, se guardó como 0', 'warning');
  } else {
    showToast('Producto agregado', 'success');
  }
  checkBudgetAlerts();
}

// ========== FOTO EN EDICION ==========
function clearEditPhotoNew() {
  if (editPhotoState.newUrl) {
    URL.revokeObjectURL(editPhotoState.newUrl);
    editPhotoState.newUrl = null;
  }
  editPhotoState.newData = null;
  editPhotoState.processPromise = null;
  const img = document.getElementById('editPhotoNewImg');
  if (img) img.removeAttribute('src');
  const wrap = document.getElementById('editPhotoNewWrap');
  if (wrap) wrap.classList.add('hidden');
}

function resetEditPhotoForm() {
  clearEditPhotoNew();
  editPhotoState.remove = false;
  editPhotoState.existingId = null;
  editPhotoState.existingFromRef = false;
  const curImg = document.getElementById('editPhotoCurrentImg');
  if (curImg) curImg.removeAttribute('src');
  const curWrap = document.getElementById('editPhotoCurrentWrap');
  if (curWrap) curWrap.classList.add('hidden');
  const input = document.getElementById('editPhotoInput');
  if (input) input.value = '';
  const lbl = document.getElementById('editPhotoPickLabel');
  if (lbl) lbl.textContent = 'Tomar foto';
  const removeBtn = document.getElementById('editPhotoRemoveBtn');
  if (removeBtn) removeBtn.classList.add('hidden');
  const hint = document.getElementById('editPhotoHint');
  if (hint) hint.textContent = 'Sin foto. Toma una si quieres guardar una referencia.';
}

function updateEditPhotoUi() {
  const hasCurrent = !!editPhotoState.existingId && !editPhotoState.remove;
  const hasNew = !!editPhotoState.newData;
  const lbl = document.getElementById('editPhotoPickLabel');
  if (lbl) lbl.textContent = (hasCurrent || hasNew) ? 'Cambiar foto' : 'Tomar foto';
  const removeBtn = document.getElementById('editPhotoRemoveBtn');
  if (removeBtn) removeBtn.classList.toggle('hidden', !editPhotoState.existingId);
  const curWrap = document.getElementById('editPhotoCurrentWrap');
  if (curWrap) curWrap.classList.toggle('hidden', !hasCurrent);
  const newWrap = document.getElementById('editPhotoNewWrap');
  if (newWrap) newWrap.classList.toggle('hidden', !hasNew);
  const hint = document.getElementById('editPhotoHint');
  if (hint) {
    if (hasCurrent && hasNew) hint.textContent = 'Compara la foto actual con la nueva antes de guardar.';
    else if (hasNew) hint.textContent = 'Nueva foto lista para guardar.';
    else if (hasCurrent) hint.textContent = 'Puedes cambiarla o quitarla; se aplica al guardar.';
    else if (editPhotoState.remove) hint.textContent = 'La foto se quitará al guardar.';
    else hint.textContent = 'Sin foto. Toma una si quieres guardar una referencia.';
  }
}

async function refreshEditPhotoPreview(product) {
  const id = editPhotoState.existingId;
  if (!id) {
    updateEditPhotoUi();
    return;
  }
  const url = await getPhotoBlobUrl(id).catch(() => null);
  if (editPhotoState.existingId !== id || editPhotoState.remove) return;
  if (!url) {
    editPhotoState.existingId = null;
    updateEditPhotoUi();
    return;
  }
  const img = document.getElementById('editPhotoCurrentImg');
  if (img) {
    img.src = url;
    img.alt = `Foto de ${product.name}`;
  }
  const caption = document.getElementById('editPhotoCurrentCaption');
  if (caption) caption.textContent = editPhotoState.existingFromRef ? 'Referencia guardada' : 'Foto actual';
  updateEditPhotoUi();
}

function handleEditPhotoSelected(event) {
  const input = event.target;
  const file = input && input.files && input.files[0];
  if (!file) return;
  if (file.type && !file.type.startsWith('image/')) {
    showToast('Selecciona una imagen', 'warning');
    input.value = '';
    return;
  }
  clearEditPhotoNew();
  editPhotoState.remove = false;
  const lbl = document.getElementById('editPhotoPickLabel');
  if (lbl) lbl.textContent = 'Procesando foto…';
  const hint = document.getElementById('editPhotoHint');
  if (hint) hint.textContent = 'Procesando foto…';
  editPhotoState.processPromise = processPhotoFile(file).then((processed) => {
    editPhotoState.newData = processed;
    if (editPhotoState.newUrl) URL.revokeObjectURL(editPhotoState.newUrl);
    editPhotoState.newUrl = URL.createObjectURL(processed.blob);
    const img = document.getElementById('editPhotoNewImg');
    if (img) img.src = editPhotoState.newUrl;
    if (input) input.value = '';
    updateEditPhotoUi();
    const nameInput = document.getElementById('editName');
    if (nameInput) nameInput.focus();
  }).catch((err) => {
    console.error('No se pudo procesar la foto', err);
    showToast('No se pudo leer la foto', 'warning');
    if (input) input.value = '';
    updateEditPhotoUi();
  });
}

function removeEditPhoto() {
  clearEditPhotoNew();
  editPhotoState.remove = true;
  const input = document.getElementById('editPhotoInput');
  if (input) input.value = '';
  updateEditPhotoUi();
}

// ========== TOAST ==========

/**
 * Toast con acción opcional de deshacer.
 * Acepta la acción como función suelta o como {label, onClick}.
 * @param {string} message
 * @param {'success'|'warning'|'danger'|'star'} type
 * @param {?(Function|{label?: string, onClick: Function})} action
 */
function showToast(message, type = 'success', action = null) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  clearTimeout(toastTimer);

  const onClick = typeof action === 'function'
    ? action
    : (action && typeof action.onClick === 'function' ? action.onClick : null);
  const label = (action && typeof action === 'object' && action.label) || 'Deshacer';

  // Guarda el último deshacer para el atajo Ctrl/Cmd+Z.
  lastUndo = onClick;

  // Acepta HTML a proposito: los mensajes llevan el icono del sprite. Todo lo que
  // se interpola aqui viene de icon() o de getCategory().label ya escapado.
  toast.innerHTML = '<span class="toast-text">' + message + '</span>';

  if (onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = label;
    btn.addEventListener('click', () => {
      hideToast();
      onClick();
    });
    toast.appendChild(btn);
  }

  toast.className = `toast ${type} show`;

  // Con acción se necesita más tiempo para que el usuario pulse "Deshacer".
  toastTimer = setTimeout(hideToast, onClick ? 7000 : 3000);
}

/** Escribe el título del modal de stats/historial aceptando HTML (para el icono). */
function setModalTitle(html) {
  const el = document.getElementById('modalTitle');
  if (el) el.innerHTML = html;
}

function hideToast() {
  clearTimeout(toastTimer);
  const toast = document.getElementById('toast');
  if (toast) toast.classList.remove('show');
}

// Atajos de teclado: Escape cierra modales, Ctrl/Cmd+Z deshace el último borrado.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeModal();
    closeAppMenu();
    closeRowMenus();
    closeAutocomplete();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && runLastUndo()) {
    e.preventDefault();
  }
});

// Al volver a la app en modo compra, recuperar el bloqueo de pantalla si se perdio.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.supermarketMode && !wakeLock) {
    requestWakeLock();
  }
});

function runLastUndo() {
  if (typeof lastUndo !== 'function') return false;
  const fn = lastUndo;
  lastUndo = null;
  hideToast();
  fn();
  return true;
}

// Evita que Escape en un input numérico propagate rarezas de iOS.
document.addEventListener('gesturestart', function (e) {
  e.preventDefault();
});