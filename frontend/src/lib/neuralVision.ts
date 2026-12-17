/**
 * MAGIDA NEURAL VISION ENGINE (On-Device Deep Learning via Google MediaPipe)
 *
 * Powers real-time AR object counting, 1,000-class retail product classification,
 * and few-shot "Teach-by-Camera" catalog recognition 100% on-device & offline-capable:
 *   1. EfficientDet-Lite0 (ObjectDetector)  -> Real-time multi-object bounding boxes + NMS
 *   2. EfficientNet-Lite2 int8 (Classifier) -> 1,000-class ImageNet -> Retail Product Taxonomy
 *   3. MobileNetV3-Small (ImageEmbedder)    -> 1024-dim L2-normalized visual fingerprints
 *
 * Dynamically imports `@mediapipe/tasks-vision` so the core POS bundle pays 0 kB overhead.
 */

import type {
  VisionBBox,
  VisionPin,
  VisualCatalogProduct,
  VisualCategory,
  VisualDetectionItem,
} from './visualCounter';
import { cropThumbnail, detectBarcodesInCanvas } from './visualCounter';

const MEDIAPIPE_WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.4.0/wasm';
const DETECTOR_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite';
const CLASSIFIER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_classifier/efficientnet_lite2/int8/1/efficientnet_lite2.tflite';
const EMBEDDER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/image_embedder/mobilenet_v3_small/float32/1/mobilenet_v3_small.tflite';

export type NeuralEngineStatus = 'idle' | 'loading_detector' | 'loading_models' | 'ready' | 'degraded' | 'error';

export interface VisualSignatureEntry {
  id: string;
  product_id: number;
  product_name?: string | null;
  category_id?: number | null;
  category_name?: string | null;
  embedding: number[];
  thumbnail_url?: string | null;
  label?: string | null;
  created_at?: string;
}

export interface LiveArDetection {
  id: string;
  label: string;
  category: string;
  score: number;
  bbox: VisionBBox;
  matchedProductId: number | null;
  isMemoryMatch?: boolean;
}

export interface RetailTaxonomyMatch {
  label: string;
  category: string;
  unit: string;
}

/** COCO classes that represent store background/people rather than retail merchandise. */
const IGNORED_COCO_CLASSES = new Set([
  'person',
  'dining table',
  'chair',
  'couch',
  'bed',
  'bench',
  'car',
  'truck',
  'bus',
  'motorcycle',
  'bicycle',
  'airplane',
  'train',
  'boat',
  'traffic light',
  'fire hydrant',
  'stop sign',
  'parking meter',
  'bird',
  'cat',
  'dog',
  'horse',
  'sheep',
  'cow',
  'elephant',
  'bear',
  'zebra',
  'giraffe',
]);

/**
 * Rich retail product taxonomy mapping ImageNet-1000 & COCO labels into clean,
 * actionable supermarket/wholesale product names & categories.
 */
const RETAIL_TAXONOMY: Array<{ keywords: string[]; label: string; category: string; unit?: string }> = [
  // Beverages
  { keywords: ['water bottle', 'mineral water'], label: 'Bottled Water', category: 'Beverages', unit: 'btl' },
  { keywords: ['pop bottle', 'soda bottle', 'cola', 'soft drink'], label: 'Soft Drink Bottle', category: 'Beverages', unit: 'btl' },
  { keywords: ['beer bottle', 'beer glass'], label: 'Beer Bottle', category: 'Beverages', unit: 'btl' },
  { keywords: ['wine bottle', 'champagne'], label: 'Wine Bottle', category: 'Beverages', unit: 'btl' },
  { keywords: ['water jug', 'pitcher', 'carafe', 'thermos', 'vacuum flask'], label: 'Beverage Jug / Flask', category: 'Beverages', unit: 'pcs' },
  { keywords: ['espresso', 'coffee mug', 'cup', 'teacup', 'goblet', 'wine glass'], label: 'Drinkware / Beverage Cup', category: 'Beverages', unit: 'pcs' },
  { keywords: ['bottle'], label: 'Bottled Drink', category: 'Beverages', unit: 'btl' },
  { keywords: ['can', 'tin', 'aluminum can'], label: 'Canned Drink', category: 'Beverages', unit: 'can' },

  // Dairy & Breakfast
  { keywords: ['milk can', 'milk', 'dairy'], label: 'Milk / Dairy Pack', category: 'Dairy & Breakfast', unit: 'pcs' },
  { keywords: ['ice cream', 'ice lolly', 'popsicle', 'yogurt'], label: 'Frozen / Dairy Treat', category: 'Dairy & Breakfast', unit: 'pcs' },
  { keywords: ['eggnog', 'butter', 'cheese', 'margarine'], label: 'Dairy Product', category: 'Dairy & Breakfast', unit: 'pcs' },
  { keywords: ['chocolate sauce', 'honey', 'jam', 'spread', 'peanut butter'], label: 'Spread / Syrup Jar', category: 'Dairy & Breakfast', unit: 'jar' },
  { keywords: ['cereal', 'oats', 'granola'], label: 'Breakfast Cereal', category: 'Dairy & Breakfast', unit: 'box' },

  // Snacks, Bakery & Prepared Food
  { keywords: ['bagel', 'beigel', 'pretzel', 'french loaf', 'baguette', 'bread', 'dough'], label: 'Bakery Loaf / Bread', category: 'Snacks & Bakery', unit: 'pcs' },
  { keywords: ['donut', 'doughnut', 'cake', 'muffin', 'cupcake', 'trifle', 'pastry', 'croissant'], label: 'Cake / Pastry', category: 'Snacks & Bakery', unit: 'pcs' },
  { keywords: ['biscuit', 'cookie', 'cracker', 'wafer', 'confectionery', 'candy'], label: 'Biscuits / Confectionery', category: 'Snacks & Bakery', unit: 'pack' },
  { keywords: ['cheeseburger', 'hotdog', 'pizza', 'burrito', 'sandwich', 'meat loaf'], label: 'Prepared Food Pack', category: 'Snacks & Bakery', unit: 'pcs' },
  { keywords: ['packet', 'pouch', 'sachet', 'chips', 'crisps'], label: 'Packaged Snack / Sachet', category: 'Snacks & Bakery', unit: 'pack' },

  // Fresh Produce
  { keywords: ['banana'], label: 'Fresh Bananas', category: 'Fresh Produce', unit: 'kg' },
  { keywords: ['apple', 'granny smith'], label: 'Fresh Apples', category: 'Fresh Produce', unit: 'kg' },
  { keywords: ['orange', 'tangerine', 'citrus'], label: 'Fresh Oranges', category: 'Fresh Produce', unit: 'kg' },
  { keywords: ['lemon', 'lime'], label: 'Fresh Lemons', category: 'Fresh Produce', unit: 'kg' },
  { keywords: ['pineapple'], label: 'Fresh Pineapple', category: 'Fresh Produce', unit: 'pcs' },
  { keywords: ['strawberry', 'fig', 'pomegranate', 'mango', 'avocado', 'papaya', 'watermelon'], label: 'Fresh Fruit', category: 'Fresh Produce', unit: 'kg' },
  { keywords: ['broccoli', 'cauliflower', 'head cabbage', 'cabbage', 'lettuce'], label: 'Fresh Leafy Greens', category: 'Fresh Produce', unit: 'pcs' },
  { keywords: ['carrot', 'cucumber', 'zucchini', 'bell pepper', 'mushroom', 'corn', 'potato', 'onion', 'tomato', 'garlic', 'ginger'], label: 'Fresh Vegetables', category: 'Fresh Produce', unit: 'kg' },

  // Groceries & Packaged Goods
  { keywords: ['carton', 'cardboard box', 'box', 'crate', 'hamper'], label: 'Boxed Retail Carton', category: 'Groceries & Staples', unit: 'box' },
  { keywords: ['grocery', 'oil', 'rice', 'flour', 'pasta', 'spaghetti', 'noodle', 'carbonara', 'consomme', 'soup'], label: 'Packaged Grocery Item', category: 'Groceries & Staples', unit: 'pack' },
  { keywords: ['jar', 'pot', 'spice', 'saltshaker', 'pepper', 'condiment', 'sauce', 'ketchup', 'mayonnaise'], label: 'Condiment / Spice Jar', category: 'Groceries & Staples', unit: 'jar' },
  { keywords: ['pill bottle', 'medicine chest', 'vitamin', 'supplement'], label: 'Health / Supplement Bottle', category: 'Personal Care & Hygiene', unit: 'btl' },

  // Personal Care & Hygiene
  { keywords: ['soap dispenser', 'soap', 'body wash', 'shower gel'], label: 'Liquid Soap / Wash', category: 'Personal Care & Hygiene', unit: 'btl' },
  { keywords: ['lotion', 'cream', 'sunscreen', 'moisturizer', 'shampoo', 'conditioner'], label: 'Lotion / Hair Care', category: 'Personal Care & Hygiene', unit: 'btl' },
  { keywords: ['perfume', 'cologne', 'deodorant', 'hair spray', 'spray'], label: 'Perfume / Body Spray', category: 'Personal Care & Hygiene', unit: 'btl' },
  { keywords: ['lipstick', 'face powder', 'cosmetic', 'makeup', 'nail polish'], label: 'Cosmetics Item', category: 'Personal Care & Hygiene', unit: 'pcs' },
  { keywords: ['toothbrush', 'toothpaste', 'mouthwash'], label: 'Oral Care Item', category: 'Personal Care & Hygiene', unit: 'pcs' },
  { keywords: ['diaper', 'nappy', 'baby wipe'], label: 'Baby Care / Diapers', category: 'Personal Care & Hygiene', unit: 'pack' },
  { keywords: ['toilet tissue', 'toilet paper', 'paper towel', 'tissue', 'napkin'], label: 'Tissue / Paper Roll', category: 'Household & Cleaning', unit: 'pack' },
  { keywords: ['band aid', 'cotton swab', 'razor'], label: 'Personal Hygiene Item', category: 'Personal Care & Hygiene', unit: 'pack' },

  // Household & Cleaning
  { keywords: ['detergent', 'bleach', 'cleaner', 'washing'], label: 'Cleaning Detergent', category: 'Household & Cleaning', unit: 'pcs' },
  { keywords: ['sponge', 'dishrag', 'mop', 'broom', 'bucket', 'pail', 'ashcan', 'trash'], label: 'Cleaning Supply', category: 'Household & Cleaning', unit: 'pcs' },
  { keywords: ['bath towel', 'towel', 'pillow', 'blanket', 'sheet'], label: 'Home Textile', category: 'Household & Cleaning', unit: 'pcs' },
  { keywords: ['frying pan', 'wok', 'Dutch oven', 'skillet', 'teapot', 'coffeepot', 'kettle', 'bowl', 'plate', 'ladle', 'spatula', 'fork', 'knife', 'spoon', 'tray', 'vase'], label: 'Kitchenware Item', category: 'Household & Cleaning', unit: 'pcs' },
  { keywords: ['toaster', 'microwave', 'blender', 'iron', 'vacuum', 'fan', 'lamp', 'bulb', 'torch', 'flashlight', 'candle', 'lighter', 'matchstick'], label: 'Home Appliance / Lighting', category: 'Household & Cleaning', unit: 'pcs' },
  { keywords: ['potted plant', 'flowerpot'], label: 'Home Decor / Plant', category: 'Household & Cleaning', unit: 'pcs' },

  // Electronics & Accessories
  { keywords: ['cell phone', 'cellular telephone', 'smartphone', 'iphone', 'mobile'], label: 'Smartphone / Mobile', category: 'Electronics & Accessories', unit: 'pcs' },
  { keywords: ['laptop', 'notebook computer', 'desktop computer', 'monitor', 'screen', 'tv', 'television', 'tablet'], label: 'Computer / Screen', category: 'Electronics & Accessories', unit: 'pcs' },
  { keywords: ['keyboard', 'mouse', 'joystick', 'remote', 'remote control', 'router', 'modem', 'hard disc', 'usb', 'adapter', 'charger', 'power bank'], label: 'Tech Accessory', category: 'Electronics & Accessories', unit: 'pcs' },
  { keywords: ['headphone', 'earphone', 'earbud', 'loudspeaker', 'speaker', 'microphone', 'radio', 'cassette'], label: 'Audio Device', category: 'Electronics & Accessories', unit: 'pcs' },
  { keywords: ['watch', 'digital watch', 'clock', 'wall clock', 'alarm clock', 'camera', 'reflex camera', 'polaroid', 'battery', 'calculator'], label: 'Electronic Gadget', category: 'Electronics & Accessories', unit: 'pcs' },
  { keywords: ['hair drier', 'hair dryer', 'electric shaver', 'trimmer'], label: 'Personal Appliance', category: 'Electronics & Accessories', unit: 'pcs' },

  // Fashion, Bags & Footwear
  { keywords: ['running shoe', 'sneaker', 'loafer', 'sandal', 'clog', 'boot', 'shoe', 'cowboy boot'], label: 'Footwear / Shoes', category: 'Fashion & Footwear', unit: 'pair' },
  { keywords: ['backpack', 'handbag', 'purse', 'suitcase', 'briefcase', 'wallet', 'mailbag', 'shopping bag', 'plastic bag'], label: 'Bag / Carry Item', category: 'Fashion & Footwear', unit: 'pcs' },
  { keywords: ['jersey', 't-shirt', 'shirt', 'jean', 'trouser', 'suit', 'jacket', 'coat', 'sweater', 'sweatshirt', 'cardigan', 'dress', 'gown', 'skirt', 'sock', 'tie', 'bow tie', 'cap', 'hat', 'sombrero', 'sunglasses', 'sunglass', 'umbrella'], label: 'Apparel / Accessory', category: 'Fashion & Footwear', unit: 'pcs' },

  // Stationery, Books & Toys
  { keywords: ['book', 'book jacket', 'comic book', 'notebook', 'binder', 'envelope', 'folder', 'calendar', 'notepad'], label: 'Book / Stationery', category: 'Stationery & Office', unit: 'pcs' },
  { keywords: ['ballpoint', 'fountain pen', 'pencil', 'pencil sharpener', 'eraser', 'ruler', 'rubber eraser', 'scissors', 'stapler', 'tape'], label: 'Office / School Supply', category: 'Stationery & Office', unit: 'pcs' },
  { keywords: ['teddy', 'teddy bear', 'toy', 'soccer ball', 'basketball', 'volleyball', 'tennis ball', 'ping-pong ball', 'racket', 'skateboard', 'kite'], label: 'Toy / Sports Item', category: 'Toys & Leisure', unit: 'pcs' },

  // Hardware & Tools
  { keywords: ['power drill', 'screwdriver', 'hammer', 'wrench', 'pliers', 'saw', 'padlock', 'lock', 'nail', 'screw', 'paint', 'brush'], label: 'Hardware / Tool', category: 'Hardware & Home', unit: 'pcs' },
];

export function formatRawClassName(raw: string): string {
  const cleaned = String(raw || '')
    .split(',')[0]
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!cleaned) return 'Retail Product';
  return cleaned
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

/** Map a raw COCO or ImageNet class label into a clean Retail product label & category. */
export function mapClassToRetailTaxonomy(rawLabel: string): RetailTaxonomyMatch {
  const lower = String(rawLabel || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  for (const rule of RETAIL_TAXONOMY) {
    if (rule.keywords.some((kw) => lower === kw || lower.includes(kw))) {
      return {
        label: rule.label,
        category: rule.category,
        unit: rule.unit || 'pcs',
      };
    }
  }
  return {
    label: formatRawClassName(rawLabel),
    category: 'General',
    unit: 'pcs',
  };
}

/** Match a taxonomy category hint against the store's actual categories list. */
export function resolveStoreCategory(hint: string, categories: VisualCategory[]): { id: number | null; name: string } {
  const norm = String(hint || '').toLowerCase().trim();
  if (!norm) {
    return categories[0] ? { id: categories[0].id, name: categories[0].name } : { id: null, name: 'General' };
  }
  const tokens = norm.split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  for (const cat of categories) {
    const cn = cat.name.toLowerCase();
    if (cn === norm || cn.includes(norm) || norm.includes(cn) || tokens.some((tok) => cn.includes(tok))) {
      return { id: cat.id, name: cat.name };
    }
  }
  return { id: null, name: hint };
}

/** Compute L2-normalized cosine similarity between two equal-length vectors. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom < 1e-8) return 0;
  return dot / denom;
}

/** L2-normalize a numeric embedding and round to 5 decimals for compact storage. */
export function normalizeEmbedding(raw: ArrayLike<number>): number[] {
  let normSq = 0;
  for (let i = 0; i < raw.length; i++) normSq += raw[i] * raw[i];
  const norm = Math.sqrt(normSq);
  if (norm < 1e-8) return [];
  const out = new Array<number>(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = Math.round((raw[i] / norm) * 100000) / 100000;
  }
  return out;
}

/** Match an embedding against the store's learned visual signatures. */
export function matchVisualMemory(
  embedding: number[],
  signatures: VisualSignatureEntry[],
  minSimilarity = 0.7
): { product_id: number; similarity: number; signature: VisualSignatureEntry } | null {
  if (!embedding || embedding.length === 0 || !signatures || signatures.length === 0) return null;

  // Track best score per product_id so multiple angles strengthen matching
  const bestPerProduct = new Map<number, { sim: number; sig: VisualSignatureEntry }>();
  for (const sig of signatures) {
    if (!Array.isArray(sig.embedding) || sig.embedding.length !== embedding.length) continue;
    const sim = cosineSimilarity(embedding, sig.embedding);
    const prev = bestPerProduct.get(sig.product_id);
    if (!prev || sim > prev.sim) {
      bestPerProduct.set(sig.product_id, { sim, sig });
    }
  }

  let best: { product_id: number; similarity: number; signature: VisualSignatureEntry } | null = null;
  for (const [product_id, info] of bestPerProduct.entries()) {
    if (info.sim >= minSimilarity && (!best || info.sim > best.similarity)) {
      best = { product_id, similarity: info.sim, signature: info.sig };
    }
  }
  return best;
}

/** Intersection-over-Union between two normalized bounding boxes. */
export function computeIoU(a: VisionBBox, b: VisionBBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const interW = Math.max(0, x2 - x1);
  const interH = Math.max(0, y2 - y1);
  const inter = interW * interH;
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Greedy Non-Maximum Suppression to remove overlapping duplicate boxes. */
export function applyNms<T extends { bbox: VisionBBox; score: number }>(items: T[], iouThreshold = 0.45): T[] {
  const sorted = [...items].sort((a, b) => b.score - a.score);
  const kept: T[] = [];
  for (const cand of sorted) {
    if (kept.some((k) => computeIoU(k.bbox, cand.bbox) > iouThreshold)) continue;
    kept.push(cand);
  }
  return kept;
}

function normalizeSearchTokens(str: string): string[] {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
}

/** Fuzzy catalog match by product label when visual memory has no signature yet. */
function fuzzyMatchCatalog(label: string, catalog: VisualCatalogProduct[]): VisualCatalogProduct | null {
  const qTokens = normalizeSearchTokens(label);
  if (qTokens.length === 0) return null;
  const qSet = new Set(qTokens);

  let best: VisualCatalogProduct | null = null;
  let bestScore = 0;
  for (const prod of catalog) {
    const pTokens = normalizeSearchTokens(prod.name);
    if (pTokens.length === 0) continue;
    let overlap = 0;
    for (const t of qSet) {
      if (pTokens.includes(t)) overlap++;
    }
    const score = overlap / Math.max(qSet.size, pTokens.length);
    if (score > bestScore) {
      bestScore = score;
      best = prod;
    }
  }
  return bestScore >= 0.5 ? best : null;
}

/** Crop a padded region from a source canvas into a standalone canvas for classifier/embedder inference. */
export function extractCropCanvas(
  source: HTMLCanvasElement,
  bbox: VisionBBox | null,
  padRatio = 0.06,
  maxDim = 256
): HTMLCanvasElement {
  const w = source.width || 1;
  const h = source.height || 1;
  let sx = 0;
  let sy = 0;
  let sw = w;
  let sh = h;
  if (bbox) {
    const px = bbox.w * padRatio;
    const py = bbox.h * padRatio;
    const nx = Math.max(0, bbox.x - px);
    const ny = Math.max(0, bbox.y - py);
    const nx2 = Math.min(1, bbox.x + bbox.w + px);
    const ny2 = Math.min(1, bbox.y + bbox.h + py);
    sx = Math.floor(nx * w);
    sy = Math.floor(ny * h);
    sw = Math.max(16, Math.ceil((nx2 - nx) * w));
    sh = Math.max(16, Math.ceil((ny2 - ny) * h));
  }
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const dw = Math.max(32, Math.round(sw * scale));
  const dh = Math.max(32, Math.round(sh * scale));
  const out = document.createElement('canvas');
  out.width = dw;
  out.height = dh;
  const ctx = out.getContext('2d');
  if (ctx) ctx.drawImage(source, sx, sy, sw, sh, 0, 0, dw, dh);
  return out;
}

// ---------------------------------------------------------------------------
// Singleton MediaPipe Engine Manager
// ---------------------------------------------------------------------------

class MagidaNeuralVisionEngine {
  private status: NeuralEngineStatus = 'idle';
  private initPromise: Promise<NeuralEngineStatus> | null = null;
  private detector: any = null;
  private classifier: any = null;
  private embedder: any = null;
  private liveCanvas: HTMLCanvasElement | null = null;
  private lastError: string | null = null;
  private catalogAutoEmbeddings = new Map<number, VisualSignatureEntry>();

  getStatus(): { status: NeuralEngineStatus; hasDetector: boolean; hasClassifier: boolean; hasEmbedder: boolean; error: string | null } {
    return {
      status: this.status,
      hasDetector: Boolean(this.detector),
      hasClassifier: Boolean(this.classifier),
      hasEmbedder: Boolean(this.embedder),
      error: this.lastError,
    };
  }

  /** Lazily download & initialize MediaPipe Vision tasks (GPU with automatic CPU fallback). */
  async init(onStatusChange?: (status: NeuralEngineStatus) => void): Promise<NeuralEngineStatus> {
    if (this.status === 'ready') {
      onStatusChange?.('ready');
      return 'ready';
    }
    if (this.initPromise) {
      const s = await this.initPromise;
      onStatusChange?.(s);
      return s;
    }

    this.initPromise = (async () => {
      try {
        this.status = 'loading_detector';
        this.lastError = null;
        onStatusChange?.('loading_detector');

        const vision = await import('@mediapipe/tasks-vision');
        const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_CDN);

        // 1. Load ObjectDetector first so live AR tracking activates immediately
        this.detector = await this.createWithDelegateFallback(
          (delegate) =>
            vision.ObjectDetector.createFromOptions(fileset, {
              baseOptions: { modelAssetPath: DETECTOR_MODEL_URL, delegate },
              runningMode: 'IMAGE',
              scoreThreshold: 0.16,
              maxResults: 40,
            })
        );

        this.status = 'loading_models';
        onStatusChange?.('loading_models');

        // 2. Load ImageEmbedder & ImageClassifier in parallel
        const [embedderRes, classifierRes] = await Promise.allSettled([
          this.createWithDelegateFallback((delegate) =>
            vision.ImageEmbedder.createFromOptions(fileset, {
              baseOptions: { modelAssetPath: EMBEDDER_MODEL_URL, delegate },
              runningMode: 'IMAGE',
              l2Normalize: true,
              quantize: false,
            })
          ),
          this.createWithDelegateFallback((delegate) =>
            vision.ImageClassifier.createFromOptions(fileset, {
              baseOptions: { modelAssetPath: CLASSIFIER_MODEL_URL, delegate },
              runningMode: 'IMAGE',
              maxResults: 5,
              scoreThreshold: 0.12,
            })
          ),
        ]);

        if (embedderRes.status === 'fulfilled') this.embedder = embedderRes.value;
        if (classifierRes.status === 'fulfilled') this.classifier = classifierRes.value;

        this.status = this.detector && this.embedder && this.classifier ? 'ready' : this.detector ? 'degraded' : 'error';
        onStatusChange?.(this.status);
        return this.status;
      } catch (err: any) {
        this.lastError = err?.message || 'Neural Vision failed to initialize';
        this.status = 'error';
        this.initPromise = null; // allow retry
        onStatusChange?.('error');
        return 'error';
      }
    })();

    return this.initPromise;
  }

  private async createWithDelegateFallback<T>(factory: (delegate: 'GPU' | 'CPU') => Promise<T>): Promise<T> {
    try {
      return await factory('GPU');
    } catch {
      return await factory('CPU');
    }
  }

  /** Fast live-video AR object detection (~5-8 FPS) using a compact offscreen canvas. */
  detectLiveVideoFrame(video: HTMLVideoElement, minScore = 0.28): LiveArDetection[] {
    if (!this.detector || !video || video.readyState < 2 || video.videoWidth < 16 || video.videoHeight < 16) {
      return [];
    }
    const maxW = 480;
    const scale = Math.min(1, maxW / video.videoWidth);
    const w = Math.max(64, Math.round(video.videoWidth * scale));
    const h = Math.max(64, Math.round(video.videoHeight * scale));

    if (!this.liveCanvas) this.liveCanvas = document.createElement('canvas');
    if (this.liveCanvas.width !== w || this.liveCanvas.height !== h) {
      this.liveCanvas.width = w;
      this.liveCanvas.height = h;
    }
    const ctx = this.liveCanvas.getContext('2d');
    if (!ctx) return [];
    ctx.drawImage(video, 0, 0, w, h);

    try {
      const result = this.detector.detect(this.liveCanvas);
      const raw: LiveArDetection[] = [];
      for (let i = 0; i < (result?.detections?.length || 0); i++) {
        const det = result.detections[i];
        const cat = det.categories?.[0];
        const score = Number(cat?.score || 0);
        const rawName = String(cat?.categoryName || '').toLowerCase().trim();
        if (score < minScore || IGNORED_COCO_CLASSES.has(rawName)) continue;

        const bb = det.boundingBox;
        if (!bb || bb.width < 8 || bb.height < 8) continue;
        const normBox: VisionBBox = {
          x: Math.max(0, Math.min(0.98, bb.originX / w)),
          y: Math.max(0, Math.min(0.98, bb.originY / h)),
          w: Math.max(0.03, Math.min(1 - bb.originX / w, bb.width / w)),
          h: Math.max(0.03, Math.min(1 - bb.originY / h, bb.height / h)),
        };
        const mapped = mapClassToRetailTaxonomy(rawName);
        raw.push({
          id: `live-${i}`,
          label: mapped.label,
          category: mapped.category,
          score,
          bbox: normBox,
          matchedProductId: null,
        });
      }
      return applyNms(raw, 0.45);
    } catch {
      return [];
    }
  }

  /** Compute a 1024-dim L2-normalized MobileNetV3 visual fingerprint for a canvas or cropped region. */
  computeEmbedding(sourceCanvas: HTMLCanvasElement, bbox: VisionBBox | null = null): number[] | null {
    if (!this.embedder) return null;
    try {
      const crop = extractCropCanvas(sourceCanvas, bbox, 0.05, 224);
      const res = this.embedder.embed(crop);
      const floatEmb = res?.embeddings?.[0]?.floatEmbedding;
      if (!floatEmb || floatEmb.length === 0) return null;
      return normalizeEmbedding(floatEmb);
    } catch {
      return null;
    }
  }

  /** Classify a single crop canvas with 1,000-class EfficientNet-Lite2. */
  classifyCrop(cropCanvas: HTMLCanvasElement): { rawLabel: string; score: number; taxonomy: RetailTaxonomyMatch } | null {
    if (!this.classifier) return null;
    try {
      const res = this.classifier.classify(cropCanvas);
      const topList = res?.classifications?.[0]?.categories || [];
      for (const c of topList) {
        const rawLabel = String(c.categoryName || c.displayName || '').trim();
        const score = Number(c.score || 0);
        if (!rawLabel || score < 0.14) continue;
        if (IGNORED_COCO_CLASSES.has(rawLabel.toLowerCase())) continue;
        return {
          rawLabel,
          score,
          taxonomy: mapClassToRetailTaxonomy(rawLabel),
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Automatically embed catalog products that already have local/data-URL product photos
   * so existing catalog items can be recognized immediately without manual teaching!
   */
  async warmCatalogPhotoEmbeddings(
    catalog: VisualCatalogProduct[],
    existingSignatures: VisualSignatureEntry[]
  ): Promise<VisualSignatureEntry[]> {
    if (!this.embedder) return [];
    const taughtIds = new Set(existingSignatures.map((s) => s.product_id));
    const candidates = catalog
      .filter(
        (p) =>
          p.image_url &&
          !taughtIds.has(p.id) &&
          !this.catalogAutoEmbeddings.has(p.id) &&
          (p.image_url.startsWith('data:image/') || p.image_url.startsWith('/'))
      )
      .slice(0, 35);

    for (const prod of candidates) {
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.crossOrigin = 'anonymous';
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Image load failed'));
          el.src = prod.image_url!;
        });
        const c = document.createElement('canvas');
        c.width = 224;
        c.height = 224;
        const ctx = c.getContext('2d');
        if (!ctx) continue;
        ctx.drawImage(img, 0, 0, 224, 224);
        const emb = this.computeEmbedding(c, null);
        if (emb && emb.length > 0) {
          this.catalogAutoEmbeddings.set(prod.id, {
            id: `auto-prod-${prod.id}`,
            product_id: prod.id,
            product_name: prod.name,
            category_id: prod.category_id ?? null,
            category_name: prod.category_name ?? null,
            embedding: emb,
            thumbnail_url: prod.image_url ?? null,
            label: prod.name,
          });
        }
      } catch {
        // skip cross-origin or unreadable thumbnails
      }
    }

    return Array.from(this.catalogAutoEmbeddings.values());
  }

  /**
   * Full Multi-Pass Neural Snapshot Analysis:
   *   Pass 1: Hardware BarcodeDetector + jsQR fallback
   *   Pass 2: EfficientDet-Lite0 multi-object localization + strict NMS
   *   Pass 3: Per-object MobileNetV3 visual fingerprint match against Taught Memory + Catalog Photos
   *   Pass 4: Per-object EfficientNet-Lite2 (1,000-class) classification + Retail Taxonomy mapping
   *   Pass 5: Whole-frame single-item fallback (handles custom boxes/sachets COCO doesn't detect)
   *   Pass 6: Visual embedding + SKU grouping into clean counted rows with individual clickable pins
   */
  async analyzeSnapshot(
    canvas: HTMLCanvasElement,
    catalog: VisualCatalogProduct[],
    categories: VisualCategory[],
    signatures: VisualSignatureEntry[],
    options: { minScore?: number; memoryThreshold?: number } = {}
  ): Promise<{
    items: VisualDetectionItem[];
    total_count: number;
    scene_summary: string;
    engine_label: string;
  }> {
    const minScore = options.minScore ?? 0.24;
    const memoryThreshold = options.memoryThreshold ?? 0.7;

    const autoCatalogSigs = await this.warmCatalogPhotoEmbeddings(catalog, signatures);
    const allSignatures = [...signatures, ...autoCatalogSigs];
    const catalogById = new Map(catalog.map((p) => [p.id, p]));

    const finalItems: VisualDetectionItem[] = [];
    const barcodeBoxes: VisionBBox[] = [];

    // Pass 1: Hardware Barcode + jsQR multi-code recognition
    const barcodeHits = await detectBarcodesInCanvas(canvas);
    const codeGroups = new Map<string, { count: number; boxes: VisionBBox[]; pins: VisionPin[] }>();
    for (const hit of barcodeHits) {
      const entry = codeGroups.get(hit.code) || { count: 0, boxes: [], pins: [] };
      entry.count += 1;
      if (hit.bbox) {
        entry.boxes.push(hit.bbox);
        barcodeBoxes.push(hit.bbox);
        entry.pins.push({
          id: `pin-bc-${hit.code}-${entry.count}`,
          x: hit.bbox.x + hit.bbox.w / 2,
          y: hit.bbox.y + hit.bbox.h / 2,
        });
      }
      codeGroups.set(hit.code, entry);
    }

    let bcIdx = 0;
    for (const [code, info] of codeGroups.entries()) {
      const lower = code.toLowerCase();
      const prod = catalog.find(
        (p) => (p.barcode && p.barcode.trim().toLowerCase() === lower) || (p.sku && p.sku.trim().toLowerCase() === lower)
      );
      const primaryBox = info.boxes[0] || null;
      const emb = this.computeEmbedding(canvas, primaryBox);
      finalItems.push({
        detection_id: `bc-${Date.now()}-${bcIdx++}`,
        label: prod ? prod.name : `Barcode ${code}`,
        count: info.count,
        confidence: prod ? 0.99 : 0.92,
        unit: prod?.unit || 'pcs',
        matched_product_id: prod ? prod.id : null,
        matched_product_name: prod ? prod.name : null,
        current_stock: prod ? Number(prod.stock_quantity) : null,
        price: prod ? Number(prod.price) : 0,
        cost: prod ? Number(prod.cost) : 0,
        category_id: prod?.category_id ?? null,
        category_name: prod?.category_name || categories[0]?.name || 'General',
        barcode: code,
        bbox: primaryBox,
        pins: info.pins,
        thumbnail_url: prod?.image_url || cropThumbnail(canvas, primaryBox),
        notes: prod ? 'Exact barcode match' : 'Scanned barcode — ready to register',
        source: 'barcode',
        create_if_new: !prod,
        embedding: emb,
      });
    }

    // Pass 2: EfficientDet-Lite0 Neural Object Detection
    interface UnitDetection {
      bbox: VisionBBox;
      score: number;
      label: string;
      categoryHint: string;
      unit: string;
      matchedProduct: VisualCatalogProduct | null;
      embedding: number[] | null;
      similarity: number | null;
      source: 'visual_memory' | 'neural_ai';
      notes: string;
    }

    const rawUnits: Array<{ bbox: VisionBBox; score: number; cocoLabel: string }> = [];
    if (this.detector) {
      try {
        const res = this.detector.detect(canvas);
        for (const det of res?.detections || []) {
          const cat = det.categories?.[0];
          const score = Number(cat?.score || 0);
          const cocoLabel = String(cat?.categoryName || '').toLowerCase().trim();
          if (score < minScore || IGNORED_COCO_CLASSES.has(cocoLabel)) continue;
          const bb = det.boundingBox;
          if (!bb || bb.width < 12 || bb.height < 12) continue;
          const normBox: VisionBBox = {
            x: Math.max(0, Math.min(0.98, bb.originX / canvas.width)),
            y: Math.max(0, Math.min(0.98, bb.originY / canvas.height)),
            w: Math.max(0.03, Math.min(1 - bb.originX / canvas.width, bb.width / canvas.width)),
            h: Math.max(0.03, Math.min(1 - bb.originY / canvas.height, bb.height / canvas.height)),
          };
          // Skip if heavily overlapping an already-detected barcode
          if (barcodeBoxes.some((b) => computeIoU(b, normBox) > 0.55)) continue;
          rawUnits.push({ bbox: normBox, score, cocoLabel });
        }
      } catch {
        // continue cleanly to whole-frame classifier/embedder pass
      }
    }

    let nmsUnits = applyNms(rawUnits, 0.44);
    // Drop giant whole-scene container boxes when smaller objects exist inside
    if (nmsUnits.length > 1) {
      nmsUnits = nmsUnits.filter((u) => u.bbox.w * u.bbox.h < 0.86);
    }

    const analyzedUnits: UnitDetection[] = [];

    // Pass 3 & 4: Per-Object Visual Memory Embedding Match + EfficientNet-Lite2 Classification
    for (const unit of nmsUnits) {
      const cropCanvas = extractCropCanvas(canvas, unit.bbox, 0.06, 240);
      const emb = this.computeEmbedding(cropCanvas, null);
      const memHit = emb ? matchVisualMemory(emb, allSignatures, memoryThreshold) : null;
      const memProduct = memHit ? catalogById.get(memHit.product_id) || null : null;

      if (memHit && memProduct) {
        analyzedUnits.push({
          bbox: unit.bbox,
          score: Math.min(0.99, Math.max(unit.score, memHit.similarity)),
          label: memProduct.name,
          categoryHint: memProduct.category_name || 'General',
          unit: memProduct.unit || 'pcs',
          matchedProduct: memProduct,
          embedding: emb,
          similarity: memHit.similarity,
          source: 'visual_memory',
          notes: `Recognized via Visual Memory (${Math.round(memHit.similarity * 100)}% match)`,
        });
        continue;
      }

      // Run 1,000-class EfficientNet-Lite2 on the crop for sharper product identification
      const cls = this.classifyCrop(cropCanvas);
      const cocoTax = mapClassToRetailTaxonomy(unit.cocoLabel);
      const useClassifier = cls && cls.score >= 0.24 && cls.taxonomy.category !== 'General';

      const chosenTax = useClassifier ? cls.taxonomy : cocoTax;
      const combinedConfidence = useClassifier ? Math.max(unit.score, cls.score) : unit.score;
      const fuzzyProd = fuzzyMatchCatalog(chosenTax.label, catalog) || (cls ? fuzzyMatchCatalog(cls.rawLabel, catalog) : null);

      analyzedUnits.push({
        bbox: unit.bbox,
        score: Math.min(0.96, combinedConfidence),
        label: fuzzyProd ? fuzzyProd.name : chosenTax.label,
        categoryHint: fuzzyProd?.category_name || chosenTax.category,
        unit: fuzzyProd?.unit || chosenTax.unit,
        matchedProduct: fuzzyProd,
        embedding: emb,
        similarity: null,
        source: 'neural_ai',
        notes: cls
          ? `Neural AI: ${formatRawClassName(cls.rawLabel)} (${Math.round(cls.score * 100)}%)`
          : `Detected ${formatRawClassName(unit.cocoLabel)} (${Math.round(unit.score * 100)}%)`,
      });
    }

    // Pass 5: Whole-frame single-product recognition fallback (catches custom packages/sachets/boxes)
    if (analyzedUnits.length === 0 && finalItems.length === 0) {
      const centerBox: VisionBBox = { x: 0.14, y: 0.12, w: 0.72, h: 0.76 };
      const centerCrop = extractCropCanvas(canvas, centerBox, 0, 256);
      const emb = this.computeEmbedding(centerCrop, null);
      const memHit = emb ? matchVisualMemory(emb, allSignatures, Math.max(0.64, memoryThreshold - 0.04)) : null;
      const memProduct = memHit ? catalogById.get(memHit.product_id) || null : null;

      if (memHit && memProduct) {
        analyzedUnits.push({
          bbox: centerBox,
          score: Math.min(0.98, memHit.similarity),
          label: memProduct.name,
          categoryHint: memProduct.category_name || 'General',
          unit: memProduct.unit || 'pcs',
          matchedProduct: memProduct,
          embedding: emb,
          similarity: memHit.similarity,
          source: 'visual_memory',
          notes: `Recognized via Visual Memory (${Math.round(memHit.similarity * 100)}% match)`,
        });
      } else {
        const cls = this.classifyCrop(centerCrop);
        if (cls && cls.score >= 0.18) {
          const fuzzyProd = fuzzyMatchCatalog(cls.taxonomy.label, catalog) || fuzzyMatchCatalog(cls.rawLabel, catalog);
          analyzedUnits.push({
            bbox: centerBox,
            score: Math.min(0.92, cls.score),
            label: fuzzyProd ? fuzzyProd.name : cls.taxonomy.label,
            categoryHint: fuzzyProd?.category_name || cls.taxonomy.category,
            unit: fuzzyProd?.unit || cls.taxonomy.unit,
            matchedProduct: fuzzyProd,
            embedding: emb,
            similarity: null,
            source: 'neural_ai',
            notes: `Single-item neural classification: ${formatRawClassName(cls.rawLabel)} (${Math.round(cls.score * 100)}%)`,
          });
        }
      }
    }

    // Pass 6: Cluster identical SKUs / visually identical units into counted groups
    interface GroupBucket {
      key: string;
      rep: UnitDetection;
      units: UnitDetection[];
    }
    const buckets: GroupBucket[] = [];

    for (const u of analyzedUnits) {
      let target: GroupBucket | undefined;
      if (u.matchedProduct) {
        target = buckets.find((b) => b.rep.matchedProduct?.id === u.matchedProduct!.id);
      } else {
        target = buckets.find((b) => {
          if (b.rep.matchedProduct) return false;
          if (b.rep.label.toLowerCase() === u.label.toLowerCase()) return true;
          if (u.embedding && b.rep.embedding && cosineSimilarity(u.embedding, b.rep.embedding) >= 0.8) {
            return true;
          }
          return false;
        });
      }

      if (target) {
        target.units.push(u);
        if (u.score > target.rep.score) target.rep = u;
      } else {
        buckets.push({ key: `${u.matchedProduct?.id ?? u.label}-${buckets.length}`, rep: u, units: [u] });
      }
    }

    buckets.forEach((bucket, idx) => {
      const rep = bucket.rep;
      const minX = Math.min(...bucket.units.map((u) => u.bbox.x));
      const minY = Math.min(...bucket.units.map((u) => u.bbox.y));
      const maxX = Math.max(...bucket.units.map((u) => u.bbox.x + u.bbox.w));
      const maxY = Math.max(...bucket.units.map((u) => u.bbox.y + u.bbox.h));
      const unionBox: VisionBBox = {
        x: Math.max(0, minX),
        y: Math.max(0, minY),
        w: Math.max(0.04, Math.min(1 - minX, maxX - minX)),
        h: Math.max(0.04, Math.min(1 - minY, maxY - minY)),
      };
      const pins: VisionPin[] = bucket.units.map((u, pIdx) => ({
        id: `pin-nn-${idx}-${pIdx}-${Date.now()}`,
        x: Math.max(0.03, Math.min(0.97, u.bbox.x + u.bbox.w / 2)),
        y: Math.max(0.03, Math.min(0.97, u.bbox.y + u.bbox.h / 2)),
      }));
      const avgConf = bucket.units.reduce((s, u) => s + u.score, 0) / bucket.units.length;
      const resolvedCat = rep.matchedProduct?.category_id
        ? { id: rep.matchedProduct.category_id, name: rep.matchedProduct.category_name || rep.categoryHint }
        : resolveStoreCategory(rep.categoryHint, categories);

      finalItems.push({
        detection_id: `nn-${Date.now()}-${idx}`,
        label: rep.label,
        count: bucket.units.length,
        confidence: Number(avgConf.toFixed(2)),
        unit: rep.unit,
        matched_product_id: rep.matchedProduct ? rep.matchedProduct.id : null,
        matched_product_name: rep.matchedProduct ? rep.matchedProduct.name : null,
        current_stock: rep.matchedProduct ? Number(rep.matchedProduct.stock_quantity) : null,
        price: rep.matchedProduct ? Number(rep.matchedProduct.price) : 0,
        cost: rep.matchedProduct ? Number(rep.matchedProduct.cost) : 0,
        category_id: resolvedCat.id,
        category_name: resolvedCat.name,
        barcode: rep.matchedProduct?.barcode || null,
        bbox: unionBox,
        pins,
        thumbnail_url: rep.matchedProduct?.image_url || cropThumbnail(canvas, rep.bbox),
        notes: rep.notes,
        source: rep.source,
        create_if_new: !rep.matchedProduct,
        embedding: rep.embedding,
        similarity: rep.similarity,
      });
    });

    const totalCount = finalItems.reduce((s, it) => s + it.count, 0);
    const memoryMatches = finalItems.filter((i) => i.source === 'visual_memory').length;
    const summaryParts: string[] = [];
    if (totalCount > 0) {
      summaryParts.push(`Counted ${totalCount} unit(s) across ${finalItems.length} product group(s)`);
      if (memoryMatches > 0) summaryParts.push(`${memoryMatches} matched from Store Visual Memory`);
    } else {
      summaryParts.push('No distinct products locked — adjust sensitivity, move closer, or tap frame to pin items.');
    }

    return {
      items: finalItems,
      total_count: totalCount,
      scene_summary: summaryParts.join(' · '),
      engine_label:
        memoryMatches > 0
          ? 'MediaPipe Neural Engine + Visual Memory'
          : 'MediaPipe Neural Engine (EfficientDet + EfficientNet)',
    };
  }
}

export const neuralVision = new MagidaNeuralVisionEngine();
