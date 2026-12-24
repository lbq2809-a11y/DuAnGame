import * as THREE from 'three';
import type {
  CatchRecordHighlight,
  FishSpeciesId,
  LeaderboardEntry,
  SonarRemoteBoatBlip,
  SpeciesMarketQuote,
  VhfChatMessage,
  WeatherStateId,
} from '../../types/environment';
import { createBoatVisualRig, type BoatVisualRig } from './BoatModel';
import type { FishSystem } from './FishSystem';
import type { SkyLightingState } from '../environment/SkySystem';
import { getWaveHeightAndNormal } from '../utils/WaveMath';

/** Maximum total vessels visible on the sea (local player + online peers + NPCs) */
const MAX_TOTAL_VESSELS = 9;
const NPC_NET_RING_VERTS = 25;
const NAMEPLATE_VISIBLE_DIST = 260;

const WARM_LAMP_COLOR = new THREE.Color(0xffefbe);
const COOL_LAMP_COLOR = new THREE.Color(0xdcf5ff);

const SPECIES_LABELS: Record<FishSpeciesId, string> = {
  ca_com: 'Cá cơm',
  ca_nuc: 'Cá nục',
  ca_trich: 'Cá trích',
  ca_ngu: 'Cá ngừ con',
};

type NpcPhase =
  | 'SAILING_TO_GROUNDS'
  | 'FISHING_LIGHT_NET'
  | 'RETURNING_TO_PORT'
  | 'HARBOR_PAUSE'
  | 'RESCUING_PLAYER';
type NpcZone = 'near' | 'mid' | 'offshore';
type NpcWealthTier = 'rookie' | 'mid' | 'veteran';

interface NpcProfile {
  id: number;
  boatCode: string;
  displayName: string;
  shortName: string;
  zone: NpcZone;
  tier: NpcWealthTier;
  initialMoneyVnd: number;
  initialCatchKg: number;
  initialPhase: NpcPhase;
  spawnX: number;
  spawnZ: number;
  spawnYaw: number;
  grounds: readonly { x: number; z: number }[];
  harborHoldX: number;
  harborHoldZ: number;
}

/**
 * 8 authentic Nghệ An NPC fishing vessels spanning 3 sea zones (near channel, mid-range, offshore)
 * and 3 balanced wealth tiers (2 rookies 3.5–6M, 3 mid 10–25M, 3 veterans 40–85M) for engaging
 * Leaderboard climbing and lively traffic entering/leaving Cảng cá Quỳnh Lập at all times.
 */
const NPC_PROFILES: readonly NpcProfile[] = [
  {
    id: -101,
    boatCode: 'NA-90214-TS',
    displayName: 'Bác Năm',
    shortName: 'Bác Năm',
    zone: 'near',
    tier: 'veteran',
    initialMoneyVnd: 58_400_000,
    initialCatchKg: 11_250,
    initialPhase: 'SAILING_TO_GROUNDS',
    spawnX: -52,
    spawnZ: -44,
    spawnYaw: 0.35,
    grounds: [
      { x: -115, z: -130 },
      { x: -75, z: -165 },
      { x: -145, z: -155 },
    ],
    harborHoldX: -26,
    harborHoldZ: 74,
  },
  {
    id: -102,
    boatCode: 'NA-91582-TS',
    displayName: 'Anh Tư',
    shortName: 'Anh Tư',
    zone: 'mid',
    tier: 'mid',
    initialMoneyVnd: 18_600_000,
    initialCatchKg: 3_920,
    initialPhase: 'FISHING_LIGHT_NET',
    spawnX: 122,
    spawnZ: -175,
    spawnYaw: -0.6,
    grounds: [
      { x: 126, z: -178 },
      { x: 168, z: -228 },
      { x: 88, z: -245 },
    ],
    harborHoldX: -18,
    harborHoldZ: 68,
  },
  {
    id: -103,
    boatCode: 'NA-93607-TS',
    displayName: 'Chú Bảy',
    shortName: 'Chú Bảy',
    zone: 'offshore',
    tier: 'veteran',
    initialMoneyVnd: 76_800_000,
    initialCatchKg: 15_420,
    initialPhase: 'RETURNING_TO_PORT',
    spawnX: -16,
    spawnZ: -195,
    spawnYaw: Math.PI,
    grounds: [
      { x: -24, z: -340 },
      { x: 74, z: -385 },
      { x: -125, z: -370 },
    ],
    harborHoldX: -34,
    harborHoldZ: 64,
  },
  {
    id: -104,
    boatCode: 'NA-92418-TS',
    displayName: 'O Lan',
    shortName: 'O Lan',
    zone: 'near',
    tier: 'mid',
    initialMoneyVnd: 13_900_000,
    initialCatchKg: 2_840,
    initialPhase: 'FISHING_LIGHT_NET',
    spawnX: 84,
    spawnZ: -95,
    spawnYaw: 1.2,
    grounds: [
      { x: 88, z: -98 },
      { x: 128, z: -120 },
      { x: 54, z: -145 },
    ],
    harborHoldX: -12,
    harborHoldZ: 60,
  },
  {
    id: -105,
    boatCode: 'NA-94801-TS',
    displayName: 'Cậu Tám',
    shortName: 'Cậu Tám',
    zone: 'mid',
    tier: 'rookie',
    initialMoneyVnd: 4_850_000,
    initialCatchKg: 790,
    initialPhase: 'SAILING_TO_GROUNDS',
    spawnX: -110,
    spawnZ: -120,
    spawnYaw: 0.45,
    grounds: [
      { x: -185, z: -215 },
      { x: -145, z: -265 },
      { x: -210, z: -170 },
    ],
    harborHoldX: -38,
    harborHoldZ: 72,
  },
  {
    id: -106,
    boatCode: 'NA-95120-TS',
    displayName: 'Bác Toàn',
    shortName: 'Bác Toàn',
    zone: 'offshore',
    tier: 'veteran',
    initialMoneyVnd: 44_200_000,
    initialCatchKg: 8_760,
    initialPhase: 'FISHING_LIGHT_NET',
    spawnX: 195,
    spawnZ: -315,
    spawnYaw: -1.1,
    grounds: [
      { x: 205, z: -320 },
      { x: 255, z: -265 },
      { x: 150, z: -375 },
    ],
    harborHoldX: -22,
    harborHoldZ: 56,
  },
  {
    id: -107,
    boatCode: 'NA-96309-TS',
    displayName: 'Anh Dũng',
    shortName: 'Anh Dũng',
    zone: 'near',
    tier: 'rookie',
    initialMoneyVnd: 3_920_000,
    initialCatchKg: 540,
    initialPhase: 'RETURNING_TO_PORT',
    spawnX: 18,
    spawnZ: -36,
    spawnYaw: Math.PI - 0.18,
    grounds: [
      { x: 38, z: -135 },
      { x: -58, z: -118 },
      { x: 12, z: -175 },
    ],
    harborHoldX: -28,
    harborHoldZ: 66,
  },
  {
    id: -108,
    boatCode: 'NA-97745-TS',
    displayName: 'Tàu Minh Phát',
    shortName: 'Minh Phát',
    zone: 'mid',
    tier: 'mid',
    initialMoneyVnd: 23_500_000,
    initialCatchKg: 5_080,
    initialPhase: 'HARBOR_PAUSE',
    spawnX: -30,
    spawnZ: 58,
    spawnYaw: 0.12,
    grounds: [
      { x: 20, z: -245 },
      { x: -86, z: -240 },
      { x: 105, z: -275 },
    ],
    harborHoldX: -30,
    harborHoldZ: 58,
  },
];

interface NpcCareerState {
  profile: NpcProfile;
  money: number;
  totalFishCaughtKg: number;
}

interface NpcBoatEntry {
  profile: NpcProfile;
  root: THREE.Group;
  lampBulbMat: THREE.MeshStandardMaterial;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  phase: NpcPhase;
  phaseTimer: number;
  groundIdx: number;
  targetX: number;
  targetZ: number;
  orbitAngle: number;
  orbitDir: 1 | -1;
  lightOn: boolean;
  lightPower: number;
  netVisible: boolean;

  // Lightweight visual overlays (0 PointLights, castShadow = false)
  nameplateSprite: THREE.Sprite;
  nameplateTex: THREE.CanvasTexture;
  nameplateMat: THREE.SpriteMaterial;
  rackHalos: THREE.Sprite[];
  rackHaloMat: THREE.SpriteMaterial;
  waterGlowDisc: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  waterGlowMat: THREE.MeshBasicMaterial;
  netLineGeo: THREE.BufferGeometry;
  netLinePosAttr: THREE.BufferAttribute;
  netLineMat: THREE.LineBasicMaterial;
  netLine: THREE.Line;
}

interface ScheduledVhfItem {
  delaySec: number;
  speaker: NpcProfile;
  text: string;
  source: 'banter' | 'reply';
}

interface BanterContext {
  weatherState: WeatherStateId;
  stormWarningSeconds: number;
  timeOfDayHours: number;
  isNight: boolean;
  schoolReport: {
    speciesName: string;
    bearingLabel: string;
    distanceFromPort: number;
  } | null;
  topPriceSpecies: { name: string; price: number } | null;
}

type BanterLineBuilder = (
  a: NpcProfile,
  b: NpcProfile,
  c: NpcProfile,
  ctx: BanterContext,
) => { speaker: NpcProfile; text: string }[];

interface BanterScript {
  id: string;
  tag: 'night' | 'storm' | 'rain' | 'market' | 'fish' | 'general';
  build: BanterLineBuilder;
}

/** 16 authentic multi-turn Central-Vietnam / Nghệ An VHF fisherman conversations (2–3 turns each). */
const BANTER_SCRIPTS: readonly BanterScript[] = [
  // --- NIGHT / FISHING LIGHTS (4 scripts) ---
  {
    id: 'night_lights_1',
    tag: 'night',
    build: (a, b, c) => [
      { speaker: a, text: 'Trời sập tối rồi, anh em bật giàn đèn cao áp lên dụ cá nổi tăm đi!' },
      { speaker: b, text: `Tàu tui vừa lên đèn xong ${a.shortName} ơi, thấy cá cơm bắt đầu cuộn dưới mạn rồi.` },
      { speaker: c, text: 'Nhớ để ý bình dầu nha mấy bác, bật đèn cả đêm máy phát ăn dầu cũng kha khá đó!' },
    ],
  },
  {
    id: 'night_lights_2',
    tag: 'night',
    build: (a, b) => [
      { speaker: a, text: `Đêm nay trăng mờ biển lặng, đánh đèn câu mực với vây cá cơm là hết bài luôn ${b.shortName} ạ!` },
      { speaker: b, text: 'Chuẩn bài luôn! Tui mới thả phao đèn giữ cá, đang quay vòng lưới đây, chúc anh em trúng đậm!' },
    ],
  },
  {
    id: 'night_lights_3',
    tag: 'night',
    build: (a, b, c) => [
      { speaker: a, text: 'Ê ngoài hướng Đông thấy tàu nào bật đèn sáng rực cả một góc trời thế?' },
      { speaker: b, text: `Tàu ${b.boatCode} của tui đó ${a.shortName}, mới nâng giàn đèn lên gom cá cho lẹ!` },
      { speaker: c, text: 'Ái chà sang dữ nha! Để tui chạy qua gần gần ké ít ánh sáng với haha.' },
    ],
  },
  {
    id: 'night_lights_4',
    tag: 'night',
    build: (a, b) => [
      { speaker: a, text: 'Mấy bác chạy ngang qua tàu đang tụ đèn nhớ giảm ga xuống 1/3 giùm cái nha, kẻo cá hoảng lặn mất!' },
      { speaker: b, text: `Ok ${a.shortName}, tui đang né rộng ra ngoài vòng phao cho bác vây gọn mẻ đó.` },
    ],
  },

  // --- STORM / ROUGH SEAS (3 scripts) ---
  {
    id: 'storm_1',
    tag: 'storm',
    build: (a, b, c) => [
      { speaker: a, text: 'Gió giật mạnh lắm rồi bà con ơi! Sóng dựng đầu bạc hết cả rồi, tranh thủ thu lưới đi!' },
      { speaker: b, text: `Tui đang kéo vội mẻ cuối rồi quay mũi chạy thẳng về Cửa biển Quỳnh Lập đây ${a.shortName}!` },
      { speaker: c, text: 'Ai vỏ tàu dưới 50% đừng chạy hết ga đâm sóng nghe, kẻo nứt ván lại phải bật SOS gọi cứu hộ!' },
    ],
  },
  {
    id: 'storm_2',
    tag: 'storm',
    build: (a, b) => [
      { speaker: a, text: 'Chớp rạch ngang trời ghê quá trời đất! Các tàu ngoài khơi giữ vững tay lái hướng về hải đăng nhé!' },
      { speaker: b, text: `Thấy tia đèn hải đăng Cảng cá Quỳnh Lập quét rồi ${a.shortName} ơi, ráng bám luồng phao mà vô bến an toàn!` },
    ],
  },
  {
    id: 'rain_1',
    tag: 'rain',
    build: (a, b, c) => [
      { speaker: a, text: 'Mưa rào dày hạt quá, tầm nhìn hơi mờ nhưng nghe bảo mưa thế này cá ngừ con dạn tiếng máy lắm.' },
      { speaker: b, text: 'Đúng rồi đó! Nãy trên Sonar tui mới thấy chấm cam cá ngừ nổi gần mặt luôn.' },
      { speaker: c, text: `Máu thì đánh nhanh một mẻ rồi vô cảng trú ${b.shortName} ơi, coi chừng nó chuyển giông bão đó!` },
    ],
  },

  // --- LIVE MARKET PRICES (3 scripts) ---
  {
    id: 'market_1',
    tag: 'market',
    build: (a, b, c, ctx) => {
      const spName = ctx.topPriceSpecies?.name ?? 'Cá ngừ con';
      const priceText = ctx.topPriceSpecies
        ? `${ctx.topPriceSpecies.price.toLocaleString('vi-VN')} đ/kg`
        : 'giá cao lắm';
      return [
        { speaker: a, text: `Mới nghe thương lái trong Chợ cá Quỳnh Lập báo hôm nay ${spName} đang thu mua tới ${priceText} lận!` },
        { speaker: b, text: `Thiệt không ${a.shortName}? Thế để tui ráng săn thêm mẻ nữa rồi vô bến chốt đơn luôn!` },
        { speaker: c, text: 'Nhớ giữ đủ đá lạnh trong hầm nha, độ tươi trên 95% còn được thưởng thêm 5% giá nữa đó!' },
      ];
    },
  },
  {
    id: 'market_2',
    tag: 'market',
    build: (a, b, _c, ctx) => {
      const spName = ctx.topPriceSpecies?.name ?? 'Cá nục';
      return [
        { speaker: a, text: `Chợ cá Quỳnh Lập sáng nay đông nghẹt người cân hàng, ${spName} lên bờ bao nhiêu hết bấy nhiêu.` },
        { speaker: b, text: 'Tuyệt vời! Chuyến này vô bán xong tui vào xưởng nâng cấp cái hầm cá cho rộng hơn.' },
      ];
    },
  },
  {
    id: 'market_3',
    tag: 'market',
    build: (a, b) => [
      { speaker: a, text: 'Trong cảng có 2 đơn hàng hằng ngày thưởng tiền triệu đó, anh em nhớ ghé bảng chợ xem trước khi bán!' },
      { speaker: b, text: `Cảm ơn ${a.shortName} nhắc nha, nãy tui thiếu chút nữa quên nhận thưởng đơn hàng luôn.` },
    ],
  },

  // --- REAL FISH SCHOOL CALLOUTS (3 scripts) ---
  {
    id: 'fish_1',
    tag: 'fish',
    build: (a, b, c, ctx) => {
      const sp = ctx.schoolReport?.speciesName ?? 'Cá nục';
      const dir = ctx.schoolReport?.bearingLabel ?? 'Đông Bắc ngoài khơi';
      const dist = ctx.schoolReport?.distanceFromPort ?? 220;
      return [
        { speaker: a, text: `Alo anh em ơi! Sonar tui mới quét thấy luồng ${sp} dày đặc ở ${dir}, cách cảng tầm ${dist}m!` },
        { speaker: b, text: `Ngon quá ${a.shortName}! Tàu ${b.boatCode} đang bẻ lái hướng đó liền đây, chừa phần với nghe!` },
        { speaker: c, text: 'Biển rộng cá nhiều, anh em cứ chia nhau mỗi tàu một vòng lưới là ấm no cả đội!' },
      ];
    },
  },
  {
    id: 'fish_2',
    tag: 'fish',
    build: (a, b, _c, ctx) => {
      const sp = ctx.schoolReport?.speciesName ?? 'Cá cơm';
      const dir = ctx.schoolReport?.bearingLabel ?? 'Bắc cửa lạch';
      const dist = ctx.schoolReport?.distanceFromPort ?? 190;
      return [
        { speaker: a, text: `Ngoài ${dir} khoảng ${dist}m thấy ${sp} nổi tăm trắng mặt biển kìa bà con ơi!` },
        { speaker: b, text: `Nhận thông tin ${a.shortName} ơi! Đang ra khỏi luồng phao đây, cảm ơn bác đã báo bãi!` },
      ];
    },
  },
  {
    id: 'fish_3',
    tag: 'fish',
    build: (a, b, c, ctx) => {
      const sp = ctx.schoolReport?.speciesName ?? 'Cá trích';
      const dir = ctx.schoolReport?.bearingLabel ?? 'Tây Bắc ngoài khơi';
      return [
        { speaker: a, text: `Có ai thấy đàn ${sp} nào gần đây không? Chạy nãy giờ mới được có nửa hầm.` },
        { speaker: b, text: `Chạy lên hướng ${dir} đi ${a.shortName}, tui mới đánh một mẻ ở đó còn sót nhiều lắm!` },
        { speaker: c, text: 'Xác nhận luôn, đàn đó đang nổi khá nông, thả lưới khép vòng nhanh là hốt gọn!' },
      ];
    },
  },

  // --- EVERYDAY CAMARADERIE / FUEL / ICE (3 scripts) ---
  {
    id: 'general_1',
    tag: 'general',
    build: (a, b, c) => [
      { speaker: a, text: 'Sáng nay biển Quỳnh Lập êm như mặt gương, nghe tiếng máy tàu nổ giòn tan thích ghê!' },
      { speaker: b, text: `Thời tiết đẹp thế này mà không đánh đầy hầm cá thì phí lắm ${a.shortName} ơi!` },
      { speaker: c, text: 'Chiều nay vô bến ai trúng quả đậm nhớ mời anh em chầu nước chè xanh ngoài cầu cảng nghe!' },
    ],
  },
  {
    id: 'general_2',
    tag: 'general',
    build: (a, b) => [
      { speaker: a, text: `Ê ${b.shortName}, hầm đá lạnh bên tàu bác còn nhiều không? Trời nắng cá dễ tụt độ tươi lắm.` },
      { speaker: b, text: 'Còn hơn nửa hầm bác ơi, tui mới mua đầy khoang đá trước khi rời bến hồi nãy.' },
    ],
  },
  {
    id: 'general_3',
    tag: 'general',
    build: (a, b, c) => [
      { speaker: a, text: 'Mấy bác chạy ra xa bờ trên 300m nhớ canh dầu Diesel còn trên 25% rồi hãy quay về cho chắc ăn.' },
      { speaker: b, text: 'Chuẩn luôn, bữa trước tui ham đuổi đàn cá ngừ quên nhìn kim dầu, phải gọi SAR-37 ra tiếp dầu giữa biển haha.' },
      { speaker: c, text: 'Có đội cứu hộ SAR-37 trực kênh 16 cũng yên tâm, nhưng giữ dầu tự chạy về vẫn lời hơn!' },
    ],
  },
];

function wrapAngleRad(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function normalizeVietnamese(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9?\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Matches multi-word phrases and short standalone tokens safely using space boundaries
 * so tokens like "ca", "da", "dau", "mo", "re", "hi", "cho" never trigger false substrings
 * (e.g. "da" won't match "dang", "dau" won't match "o dau", "ca" won't match "cach").
 */
function hasAnyKeyword(norm: string, keywords: readonly string[]): boolean {
  const padded = ` ${norm.replace(/\?/g, ' ')} `;
  for (let i = 0; i < keywords.length; i++) {
    const kw = keywords[i];
    if (padded.includes(` ${kw} `)) {
      return true;
    }
  }
  return false;
}

const FISH_INTENT_KEYWORDS = [
  'o dau',
  'o mo',
  'cho mo',
  'huong mo',
  'mo rua',
  'dau rua',
  'tim ca',
  'bat ca',
  'cau o',
  'ra mo',
  'chi cho',
  'chi bai',
  'bai ca',
  'dan ca',
  'luong ca',
  'ca com',
  'ca nuc',
  'ca trich',
  'ca ngu',
  'ca thu',
  'sonar',
  'ca',
  'bai',
  'dan',
  'luong',
] as const;

const MARKET_INTENT_KEYWORDS = [
  'gia ca',
  'sot gia',
  'bao nhieu',
  'may tien',
  'thu mua',
  'ban ca',
  'gia',
  'ban',
  'cho',
  'dat',
  're',
] as const;

const WEATHER_INTENT_KEYWORDS = [
  'thoi tiet',
  'bao',
  'mua',
  'gio',
  'song',
  'troi',
  'rang',
] as const;

const RESCUE_SUPPLY_INTENT_KEYWORDS = [
  'het dau',
  'da lanh',
  'sua tau',
  'cuu ho',
  'dau',
  'da',
  'sua',
  'cuu',
  'sos',
  'hong',
  'het',
] as const;

const GREETING_INTENT_KEYWORDS = [
  'chao',
  'hi',
  'hello',
  'alo',
  'anh em',
  'may bac',
  'ba con',
  'o lan',
  'bac nam',
  'anh tu',
  'chu bay',
  'cau tam',
  'bac toan',
  'anh dung',
  'minh phat',
  'khoe khong',
  'di mo',
] as const;

const QUESTION_FALLBACK_KEYWORDS = [
  'rua',
  'chi',
  'rang',
  'khong',
  'nhi',
  'vay',
  'the',
  'sao',
] as const;

function createRadialGlowTexture(innerRgba: string, midRgba: string, size = 128): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, innerRgba);
    grad.addColorStop(0.32, midRgba);
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createNpcNameplateTexture(boatCode: string, displayName: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 340;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const padX = 10;
    const padY = 10;
    const w = canvas.width - padX * 2;
    const h = canvas.height - padY * 2;
    const r = 14;
    ctx.beginPath();
    ctx.moveTo(padX + r, padY);
    ctx.lineTo(padX + w - r, padY);
    ctx.quadraticCurveTo(padX + w, padY, padX + w, padY + r);
    ctx.lineTo(padX + w, padY + h - r);
    ctx.quadraticCurveTo(padX + w, padY + h, padX + w - r, padY + h);
    ctx.lineTo(padX + r, padY + h);
    ctx.quadraticCurveTo(padX, padY + h, padX, padY + h - r);
    ctx.lineTo(padX, padY + r);
    ctx.quadraticCurveTo(padX, padY, padX + r, padY);
    ctx.closePath();

    ctx.fillStyle = 'rgba(26, 18, 6, 0.78)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
    ctx.stroke();

    ctx.font = 'bold 19px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fef3c7';
    ctx.fillText(`[${boatCode}] · ${displayName}`, canvas.width * 0.5, canvas.height * 0.5 + 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}

export interface NpcFleetUpdateInput {
  dt: number;
  elapsedSeconds: number;
  timeOfDayHours: number;
  waveIntensity: number;
  camera: THREE.Camera;
  lighting: SkyLightingState;
  playerX: number;
  playerZ: number;
  localBoatCode: string;
  localSosActive: boolean;
  localSosElapsedSec: number;
  weatherState: WeatherStateId;
  stormWarningSeconds: number;
  fishSystem: FishSystem;
  marketQuotes: Record<FishSpeciesId, SpeciesMarketQuote>;
}

/**
 * Autonomous 8-Boat Nghệ An NPC Fishing Fleet (total up to 9 vessels on sea).
 * Mobile-FPS Optimized:
 *   - Builds ONE single shared `BoatVisualRig` template and clones it for all 8 NPC vessels
 *     (ZERO duplicate 1024x512 PBR CanvasTextures or BufferGeometries, 1 flag wave pass total!)
 *   - ZERO PointLights, castShadow = false & receiveShadow = false on all NPC meshes
 *   - Dynamically yields vessel slots 1-for-1 as real online players join
 *   - Simulates live Leaderboard progression + 16 multi-turn VHF conversations & player interaction!
 */
export class NpcFleetSystem {
  private readonly scene: THREE.Scene;
  private readonly sharedTemplateRig: BoatVisualRig;
  private readonly entries: NpcBoatEntry[] = [];
  private readonly careerMap = new Map<number, NpcCareerState>();

  private readonly sharedLampHaloTex: THREE.CanvasTexture;
  private readonly sharedWaterGlowTex: THREE.CanvasTexture;
  private readonly sharedWaterGlowGeo: THREE.PlaneGeometry;
  private readonly tempLampColor = new THREE.Color();

  // Multi-turn VHF Banter & Interactive Chat Scheduler
  private banterHostEnabled = true;
  private banterTimerSec = 28; // First lively conversation arrives quickly (~28s in)
  private lastBanterScriptId = '';
  private replyCooldownSec = 0; // Strictly separate 3s cooldown ONLY for direct player replies
  private achievementReplyCooldown = 0;
  private leaderboardTickSec = 72;
  private radioSeq = 0;
  private readonly scheduledVhfQueue: ScheduledVhfItem[] = [];
  private onNpcVhfMessage?: (msg: VhfChatMessage) => void;
  private onNpcRescuedPlayer?: (npcBoatCode: string, npcName: string) => void;

  // Snapshot of latest live context so chat replies can cite real fish/weather/prices
  private lastFishSystem: FishSystem | null = null;
  private lastWeatherState: WeatherStateId = 'BREEZY';
  private lastStormWarningSec = 0;
  private lastMarketQuotes: Record<FishSpeciesId, SpeciesMarketQuote> | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // Initialize live leaderboard career ledger for all 8 Nghệ An captains
    for (const p of NPC_PROFILES) {
      this.careerMap.set(p.id, {
        profile: p,
        money: p.initialMoneyVnd,
        totalFishCaughtKg: p.initialCatchKg,
      });
    }

    // Build ONE shared BoatVisualRig template (all 8 NPCs share its geometries & PBR textures!)
    this.sharedTemplateRig = createBoatVisualRig({ registrationNumber: '' });
    this.sharedTemplateRig.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });

    this.sharedLampHaloTex = createRadialGlowTexture(
      'rgba(255, 252, 230, 0.9)',
      'rgba(250, 210, 120, 0.32)',
      128,
    );
    this.sharedWaterGlowTex = createRadialGlowTexture(
      'rgba(92, 242, 224, 0.5)',
      'rgba(32, 186, 198, 0.2)',
      256,
    );
    this.sharedWaterGlowGeo = new THREE.PlaneGeometry(1, 1);
    this.sharedWaterGlowGeo.rotateX(-Math.PI * 0.5);

    // Start with all 8 NPC vessels active (9 total with local player) until online peers join
    this.syncTargetNpcCount(0);
  }

  public setOnNpcVhfMessage(cb: (msg: VhfChatMessage) => void): void {
    this.onNpcVhfMessage = cb;
  }

  public setOnNpcRescuedPlayer(cb: (npcBoatCode: string, npcName: string) => void): void {
    this.onNpcRescuedPlayer = cb;
  }

  /** Builds an authentic Nghệ An NPC VHF callout announcing a newly spawned Golden Fish School & circling seagulls. */
  public buildGoldenSchoolCallout(info: {
    speciesName: string;
    bearingLabel: string;
    distanceFromPort: number;
    durationSec: number;
  }): VhfChatMessage {
    const speakerPool = NPC_PROFILES.filter((p) => p.tier !== 'rookie');
    const speaker = speakerPool[Math.floor(Math.random() * speakerPool.length)] ?? NPC_PROFILES[0];
    const mins = (info.durationSec / 60).toFixed(1).replace('.0', '');
    const templates = [
      `✨ Alo anh em ơi! Ngoài ${info.bearingLabel} cách cảng tầm ${info.distanceFromPort}m thấy đàn hải âu chao liệng đông nghẹt — Luồng Cá Hoàng Kim (${info.speciesName} giá ×1.8) đang nổi, mau chạy ra vây trong ${mins} phút nghe!`,
      `✨ Bà con chú ý! Phía ${info.bearingLabel} (~${info.distanceFromPort}m) chim hải âu đang quần đảo trên Luồng Cá Hoàng Kim ${info.speciesName} cực hiếm (bán ×1.8 giá), tranh thủ ra lưới đi!`,
    ];
    return {
      id: `golden_npc_vhf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      playerId: speaker.id,
      displayName: speaker.displayName,
      boatCode: speaker.boatCode,
      text: templates[Math.floor(Math.random() * templates.length)],
      timestamp: Date.now(),
      system: false,
    };
  }

  /** Returns live telemetry if an NPC vessel is currently en route to rescue the local player's SOS. */
  public getActiveRescuerInfo(
    playerX: number,
    playerZ: number,
  ): { boatCode: string; displayName: string; distanceMeters: number } | null {
    for (let i = 0; i < this.entries.length; i++) {
      const npc = this.entries[i];
      if (npc.phase === 'RESCUING_PLAYER') {
        return {
          boatCode: npc.profile.boatCode,
          displayName: npc.profile.displayName,
          distanceMeters: Math.hypot(npc.x - playerX, npc.z - playerZ),
        };
      }
    }
    return null;
  }

  /**
   * Controls whether this client acts as the single Multiplayer Banter Host.
   * When multiple players are Online, only the client with the lowest lexicographical `playerId`
   * runs the multi-turn banter clock and broadcasts lines via `npc_vhf_chat`; others pause banter
   * and display relayed lines cleanly without duplication.
   */
  public setBanterHostEnabled(enabled: boolean): void {
    if (this.banterHostEnabled === enabled) return;
    this.banterHostEnabled = enabled;
    if (!enabled) {
      // Cancel pending ambient banter turns so non-host clients never emit overlapping scripts
      for (let i = this.scheduledVhfQueue.length - 1; i >= 0; i--) {
        if (this.scheduledVhfQueue[i].source === 'banter') {
          this.scheduledVhfQueue.splice(i, 1);
        }
      }
    }
  }

  public getNpcCount(): number {
    return this.entries.length;
  }

  /** Returns live simulated Leaderboard entries for all 8 Nghệ An NPC captains. */
  public getLeaderboardEntries(): LeaderboardEntry[] {
    const list: LeaderboardEntry[] = [];
    for (const state of this.careerMap.values()) {
      list.push({
        rank: 0,
        playerId: state.profile.id,
        displayName: state.profile.displayName,
        boatCode: state.profile.boatCode,
        money: Math.round(state.money),
        totalFishCaughtKg: Math.round(state.totalFishCaughtKg),
        isNpc: true,
        isOnline: false,
      });
    }
    return list;
  }

  /**
   * Adjusts active NPC fleet count so total vessels on sea = max(onlinePlayers, 9):
   *   0 remote peers (solo/Offline) -> 8 NPCs
   *   k remote peers                -> max(0, 8 - k) NPCs
   */
  public syncTargetNpcCount(onlineRemoteCount: number): void {
    const totalRealPlayers = 1 + Math.max(0, onlineRemoteCount);
    const desiredNpcCount = Math.min(
      NPC_PROFILES.length,
      Math.max(0, MAX_TOTAL_VESSELS - totalRealPlayers),
    );

    while (this.entries.length > desiredNpcCount) {
      const removed = this.entries.pop();
      if (removed) this.disposeEntry(removed);
    }

    while (this.entries.length < desiredNpcCount) {
      const profile = NPC_PROFILES[this.entries.length];
      this.entries.push(this.createNpcBoat(profile));
    }
  }

  /**
   * Schedules a celebratory / playful NPC VHF remark 2–3.5s after the player lands a big haul (> 250 kg)
   * or unlocks a new species / breaks a personal kg record.
   */
  public notifyPlayerCatchAchievement(
    playerBoatCode: string,
    totalKg: number,
    highlights: readonly CatchRecordHighlight[],
    playerX: number,
    playerZ: number,
  ): void {
    if (this.entries.length === 0 || this.achievementReplyCooldown > 0) return;
    const isBigHaul = totalKg >= 250;
    const hasHighlight = highlights.length > 0;
    if (!isBigHaul && !hasHighlight) return;

    this.achievementReplyCooldown = 25;

    // Pick the nearest active NPC vessel so the callout feels grounded in the world
    let speaker = this.entries[0].profile;
    let bestDist = Infinity;
    for (const npc of this.entries) {
      const d = Math.hypot(npc.x - playerX, npc.z - playerZ);
      if (d < bestDist) {
        bestDist = d;
        speaker = npc.profile;
      }
    }

    let text: string;
    const rec = highlights.find((h) => h.isNewRecord);
    const newlyUnlocked = highlights.find((h) => h.isNewSpecies);

    if (rec) {
      const lines = [
        `Trời ơi, tàu ${playerBoatCode} vừa phá kỷ lục ${rec.speciesName} (${rec.haulKg.toLocaleString('vi-VN')} kg) luôn hả? Mát tay quá bác ơi!`,
        `Chà, nghe tin tàu ${playerBoatCode} lập kỷ lục mới ${rec.speciesName} ${rec.haulKg.toLocaleString('vi-VN')} kg rồi nha, vô cảng khao anh em đi!`,
      ];
      text = lines[Math.floor(Math.random() * lines.length)];
    } else if (newlyUnlocked) {
      text = `Chúc mừng tàu ${playerBoatCode} mới săn được mẻ ${newlyUnlocked.speciesName} đầu tiên (${newlyUnlocked.haulKg.toLocaleString('vi-VN')} kg) nha, ghi vào Sổ Tay liền đi!`;
    } else {
      const bigLines = [
        `Chà, tàu ${playerBoatCode} trúng quả đậm ${totalKg.toLocaleString('vi-VN')} kg rồi nha, vô bờ khao anh em đi!`,
        `Nhìn từ xa thấy tàu ${playerBoatCode} kéo mẻ ${totalKg.toLocaleString('vi-VN')} kg cá trắng mặt nước luôn kìa, bội thu quá!`,
        `Quá đỉnh tàu ${playerBoatCode} ơi! Một mẻ ${totalKg.toLocaleString('vi-VN')} kg thế này về Chợ cá Quỳnh Lập cầm chắc tiền chục triệu!`,
      ];
      text = bigLines[Math.floor(Math.random() * bigLines.length)];
    }

    this.scheduledVhfQueue.push({
      delaySec: 2.1 + Math.random() * 1.4,
      speaker,
      text,
      source: 'reply',
    });
  }

  /**
   * Always responds to the local player's VHF chat message (100% chance when < 5 real players online),
   * completely independent of ambient `banter` cooldown or `banterHostEnabled`.
   * Only uses a short 3s reply-only anti-spam cooldown. Understands accent-insensitive Vietnamese
   * and Nghệ An / Central-Vietnam fisherman phrasing.
   */
  public handlePlayerChatMessage(
    rawText: string,
    playerBoatCode: string,
    onlineRemoteCount: number,
    playerX = 0,
    playerZ = 0,
  ): void {
    if (this.entries.length === 0) return;
    if (this.replyCooldownSec > 0) return;

    // 100% reply rate when room has < 5 real players (i.e. < 4 remote peers); taper gently when crowded
    if (onlineRemoteCount >= 4 && Math.random() > 0.35) {
      return;
    }

    const norm = normalizeVietnamese(rawText);
    if (!norm) return;

    this.replyCooldownSec = 3.0;

    // Pick a specific captain if the player called them by name, otherwise pick a random active NPC
    let speaker = this.entries[Math.floor(Math.random() * this.entries.length)].profile;
    for (const entry of this.entries) {
      const shortNorm = normalizeVietnamese(entry.profile.shortName);
      const dispNorm = normalizeVietnamese(entry.profile.displayName);
      if (hasAnyKeyword(norm, [shortNorm, dispNorm])) {
        speaker = entry.profile;
        break;
      }
    }

    let reply: string;

    if (hasAnyKeyword(norm, FISH_INTENT_KEYWORDS)) {
      const nearest = this.lastFishSystem?.getNearestActiveSchoolReport(playerX, playerZ) ?? null;
      if (nearest) {
        const templates = [
          `Ngoài hướng ${nearest.directionLabel} cách khoảng ${nearest.distanceMeters}m đang có đàn ${nearest.speciesName} dày lắm ${playerBoatCode} ơi, chạy ra mà vây!`,
          `Báo ${playerBoatCode}: Sonar tui mới quét thấy đàn ${nearest.speciesName} cách tàu bác tầm ${nearest.distanceMeters}m hướng ${nearest.directionLabel} đó, ra đánh liền đi!`,
          `Ra hướng ${nearest.directionLabel} tầm ${nearest.distanceMeters}m đi ${playerBoatCode}, đàn ${nearest.speciesName} đang nổi gần mặt nước ngoài nớ nhiều lắm!`,
        ];
        reply = templates[Math.floor(Math.random() * templates.length)];
      } else {
        const report = this.lastFishSystem?.getRandomActiveSchoolReport() ?? null;
        if (report) {
          reply = `${playerBoatCode} ơi, tui mới thấy đàn ${report.speciesName} dày ở ${report.bearingLabel}, cách cảng khoảng ${report.distanceFromPort}m đó, chạy qua mau đi!`;
        } else {
          reply = `Chạy thẳng hướng Bắc qua hàng phao Cửa biển Quỳnh Lập tầm 200m là hay có cá cơm với cá nục lắm ${playerBoatCode} ạ!`;
        }
      }
    } else if (hasAnyKeyword(norm, MARKET_INTENT_KEYWORDS)) {
      const best = this.findTopPricedSpecies();
      if (best) {
        reply = `Hôm nay Chợ cá Quỳnh Lập đang thu mua ${best.name} cao nhất tầm ${best.price.toLocaleString('vi-VN')} đ/kg đó ${playerBoatCode}, nhớ giữ đá lạnh cho cá tươi nhé!`;
      } else {
        reply = `Giá cá trong cảng đổi vào 6 giờ sáng mỗi ngày đó ${playerBoatCode}, giữ độ tươi trên 95% còn được cộng thêm 5% giá!`;
      }
    } else if (hasAnyKeyword(norm, WEATHER_INTENT_KEYWORDS)) {
      if (this.lastWeatherState === 'STORM' || this.lastStormWarningSec > 0) {
        reply = `Thời tiết xấu lắm rồi ${playerBoatCode} ơi, gió giật sóng lớn, tranh thủ chạy về Cảng cá Quỳnh Lập trú cho chắc ăn!`;
      } else if (this.lastWeatherState === 'RAIN') {
        reply = `Đang có mưa rào nhẹ ${playerBoatCode} ạ, sóng hơi nhấp nhô chút nhưng cá ngừ lại dạn tiếng máy nổi sát mặt lắm đó!`;
      } else {
        reply = `Biển lúc này đang êm đẹp lắm ${playerBoatCode} ơi, tranh thủ ra khơi làm vài mẻ cho đầy hầm đi!`;
      }
    } else if (hasAnyKeyword(norm, RESCUE_SUPPLY_INTENT_KEYWORDS)) {
      reply = `Nếu lỡ cạn dầu hay hư vỏ ngoài khơi cứ bấm nút SOS trên VHF 16, anh em Quỳnh Lập hoặc tàu SAR-37 chạy qua ứng cứu liền nha ${playerBoatCode}!`;
    } else if (hasAnyKeyword(norm, GREETING_INTENT_KEYWORDS)) {
      const greetings = [
        `Chào thuyền trưởng ${playerBoatCode} nha! ${speaker.shortName} nghe rõ kênh 16 đây, chúc bác chuyến này thuận buồm xuôi gió, đầy ắp hầm cá!`,
        `Alo nghe rõ tàu ${playerBoatCode}! Hôm nay anh em Quỳnh Lập ra khơi đông vui quá, cần hỏi bãi cá ở mô cứ hú tui nghe!`,
        `Chào bác ${playerBoatCode}! Cứ bám Sonar mà vây lưới, hỏi bãi cá hay giá chợ cứ nhắn tự nhiên nhé!`,
      ];
      reply = greetings[Math.floor(Math.random() * greetings.length)];
    } else if (norm.includes('?') || hasAnyKeyword(norm, QUESTION_FALLBACK_KEYWORDS)) {
      const questionFallbacks = [
        `Nghe rõ rồi ${playerBoatCode} ơi! Hôm nay biển Quỳnh Lập khá thuận lợi, bác cứ mở Sonar soi hướng Bắc hoặc hỏi tui "cá ở mô" để tui chỉ bãi cho nha!`,
        `À ý bác hỏi chuyện đánh bắt phải không ${playerBoatCode}? Cứ bám đàn cá gần nhất, đêm bật đèn [L] gom cá rồi thả lưới [F] là ấm no liền!`,
        `Tàu ${speaker.boatCode} nghe rõ bác ${playerBoatCode}! Có gì cần hỏi bãi cá, giá chợ hay thời tiết cứ nhắn lại tui trả lời liền nghe!`,
      ];
      reply = questionFallbacks[Math.floor(Math.random() * questionFallbacks.length)];
    } else {
      const genericReplies = [
        `Nghe rõ rồi ${playerBoatCode} ơi! Tàu ${speaker.boatCode} tui cũng đang quần thảo ngoài này, chúc bác trúng mẻ lớn nha!`,
        `Chuẩn luôn ${playerBoatCode} ạ! Lát vô Cảng cá Quỳnh Lập bán cá xong anh em giao lưu nước chè nhé!`,
        `Ok bác ${playerBoatCode}, giữ liên lạc kênh 16 nha, có đàn cá lớn mô tui hú liền!`,
      ];
      reply = genericReplies[Math.floor(Math.random() * genericReplies.length)];
    }

    this.scheduledVhfQueue.push({
      delaySec: 1.5 + Math.random() * 1.4,
      speaker,
      text: reply,
      source: 'reply',
    });
  }

  private findTopPricedSpecies(): { name: string; price: number } | null {
    if (!this.lastMarketQuotes) return null;
    let bestId: FishSpeciesId = 'ca_ngu';
    let bestMult = -1;
    let bestPrice = 0;
    const keys: FishSpeciesId[] = ['ca_com', 'ca_nuc', 'ca_trich', 'ca_ngu'];
    for (const sp of keys) {
      const q = this.lastMarketQuotes[sp];
      if (q && q.multiplier > bestMult) {
        bestMult = q.multiplier;
        bestId = sp;
        bestPrice = q.currentPriceVnd;
      }
    }
    return { name: SPECIES_LABELS[bestId], price: bestPrice };
  }

  private awardNpcSimulatedTrip(profile: NpcProfile): void {
    const career = this.careerMap.get(profile.id);
    if (!career) return;
    let kgGain: number;
    let vndGain: number;
    if (profile.tier === 'rookie') {
      kgGain = 45 + Math.random() * 75;
      vndGain = 220_000 + Math.random() * 480_000;
    } else if (profile.tier === 'mid') {
      kgGain = 80 + Math.random() * 120;
      vndGain = 450_000 + Math.random() * 820_000;
    } else {
      kgGain = 110 + Math.random() * 150;
      vndGain = 680_000 + Math.random() * 1_150_000;
    }
    career.totalFishCaughtKg += Math.round(kgGain);
    career.money += Math.round(vndGain / 10_000) * 10_000;
  }

  public update(input: NpcFleetUpdateInput): void {
    const dt = Math.min(Math.max(input.dt, 0), 0.05);
    const {
      elapsedSeconds,
      timeOfDayHours,
      waveIntensity,
      camera,
      lighting,
      playerX,
      playerZ,
      localBoatCode,
      localSosActive,
      localSosElapsedSec,
      weatherState,
      stormWarningSeconds,
      fishSystem,
      marketQuotes,
    } = input;

    this.lastFishSystem = fishSystem;
    this.lastWeatherState = weatherState;
    this.lastStormWarningSec = stormWarningSeconds;
    this.lastMarketQuotes = marketQuotes;

    if (this.replyCooldownSec > 0) {
      this.replyCooldownSec = Math.max(0, this.replyCooldownSec - dt);
    }
    if (this.achievementReplyCooldown > 0) {
      this.achievementReplyCooldown = Math.max(0, this.achievementReplyCooldown - dt);
    }

    // Periodic Leaderboard progression tick every 65–88s so rankings feel dynamically alive
    this.leaderboardTickSec -= dt;
    if (this.leaderboardTickSec <= 0) {
      this.leaderboardTickSec = 65 + Math.random() * 23;
      const randomProfile = NPC_PROFILES[Math.floor(Math.random() * NPC_PROFILES.length)];
      this.awardNpcSimulatedTrip(randomProfile);
    }

    // Process queued multi-turn & reactive VHF messages cleanly
    for (let q = this.scheduledVhfQueue.length - 1; q >= 0; q--) {
      const item = this.scheduledVhfQueue[q];
      item.delaySec -= dt;
      if (item.delaySec <= 0) {
        this.scheduledVhfQueue.splice(q, 1);
        if (item.source === 'banter' && !this.banterHostEnabled) {
          continue;
        }
        this.dispatchVhfLine(item.speaker, item.text);
      }
    }

    if (this.entries.length === 0) return;

    // Animate shared flag & contact-foam shader ONCE per frame for ALL 8 cloned NPC vessels!
    this.sharedTemplateRig.update(dt, elapsedSeconds, lighting);

    // Dispatch nearest NPC boat after 5s of active local SOS if no real player rescued yet
    if (localSosActive && localSosElapsedSec >= 5.0) {
      let hasRescuer = false;
      for (let i = 0; i < this.entries.length; i++) {
        if (this.entries[i].phase === 'RESCUING_PLAYER') {
          hasRescuer = true;
          break;
        }
      }
      if (!hasRescuer && this.entries.length > 0) {
        let nearestNpc = this.entries[0];
        let bestDist = Infinity;
        for (let i = 0; i < this.entries.length; i++) {
          const d = Math.hypot(this.entries[i].x - playerX, this.entries[i].z - playerZ);
          if (d < bestDist) {
            bestDist = d;
            nearestNpc = this.entries[i];
          }
        }
        nearestNpc.phase = 'RESCUING_PLAYER';
        nearestNpc.phaseTimer = 0;
        nearestNpc.netVisible = false;
        this.dispatchVhfLine(
          nearestNpc.profile,
          `Giữ vững tay lái nhé ${localBoatCode}, ${nearestNpc.profile.displayName} đang bẻ lái qua tiếp dầu ứng cứu liền!`,
        );
      }
    }

    const nightFactor = lighting.nightFactor;

    for (let i = 0; i < this.entries.length; i++) {
      const npc = this.entries[i];
      npc.phaseTimer += dt;

      // 1. Autonomous zone state machine (+ SOS Player Rescue state!)
      const ground = npc.profile.grounds[npc.groundIdx];
      let desiredSpeed = 3.8;
      let goalX = npc.targetX;
      let goalZ = npc.targetZ;

      if (npc.phase === 'RESCUING_PLAYER') {
        if (!localSosActive) {
          // Player cancelled SOS or another real player rescued them first -> resume fishing
          npc.phase = 'SAILING_TO_GROUNDS';
          npc.phaseTimer = 0;
        } else {
          goalX = playerX;
          goalZ = playerZ;
          const distToPlayer = Math.hypot(playerX - npc.x, playerZ - npc.z);
          desiredSpeed = distToPlayer > 52 ? 5.8 : 4.2;
          npc.lightOn = nightFactor > 0.3;
          npc.netVisible = false;

          if (distToPlayer <= 45) {
            this.onNpcRescuedPlayer?.(npc.profile.boatCode, npc.profile.displayName);
            this.dispatchVhfLine(
              npc.profile,
              `Đã tiếp 40% dầu & gia cố tạm 40% vỏ cho tàu ${localBoatCode} rồi nha! Tranh thủ chạy về Cảng cá Quỳnh Lập sớm nghe!`,
            );
            npc.phase = 'SAILING_TO_GROUNDS';
            npc.phaseTimer = 0;
          }
        }
      } else if (npc.phase === 'SAILING_TO_GROUNDS') {
        goalX = ground.x;
        goalZ = ground.z;
        desiredSpeed = npc.profile.zone === 'offshore' ? 4.8 : 4.2;
        npc.lightOn = nightFactor > 0.55;
        npc.netVisible = false;

        if (Math.hypot(goalX - npc.x, goalZ - npc.z) < 24) {
          npc.phase = 'FISHING_LIGHT_NET';
          npc.phaseTimer = 0;
          npc.orbitAngle = Math.atan2(npc.z - ground.z, npc.x - ground.x);
          npc.orbitDir = Math.random() < 0.5 ? 1 : -1;
        }
      } else if (npc.phase === 'FISHING_LIGHT_NET') {
        const fishingDuration = 54 + (i % 4) * 14;
        const orbitRadius = 21;
        npc.orbitAngle += npc.orbitDir * 0.11 * dt;
        goalX = ground.x + Math.cos(npc.orbitAngle) * orbitRadius;
        goalZ = ground.z + Math.sin(npc.orbitAngle) * orbitRadius;
        desiredSpeed = 1.9;
        npc.lightOn = nightFactor > 0.22 || npc.phaseTimer < fishingDuration * 0.65;
        npc.netVisible = npc.phaseTimer > 7 && npc.phaseTimer < fishingDuration - 6;

        if (npc.phaseTimer >= fishingDuration) {
          npc.phase = 'RETURNING_TO_PORT';
          npc.phaseTimer = 0;
          npc.netVisible = false;
        }
      } else if (npc.phase === 'RETURNING_TO_PORT') {
        goalX = npc.profile.harborHoldX;
        goalZ = npc.profile.harborHoldZ;
        desiredSpeed = 4.3;
        npc.lightOn = nightFactor > 0.5;
        npc.netVisible = false;

        if (Math.hypot(goalX - npc.x, goalZ - npc.z) < 17) {
          npc.phase = 'HARBOR_PAUSE';
          npc.phaseTimer = 0;
          // Award simulated catch revenue when an NPC vessel returns to Cảng cá Quỳnh Lập!
          this.awardNpcSimulatedTrip(npc.profile);
        }
      } else {
        // HARBOR_PAUSE outside Cảng cá Quỳnh Lập berth before departing again
        desiredSpeed = 0.0;
        npc.lightOn = false;
        npc.netVisible = false;
        if (npc.phaseTimer >= 12 + (i % 4) * 5) {
          npc.groundIdx = (npc.groundIdx + 1) % npc.profile.grounds.length;
          npc.targetX = npc.profile.grounds[npc.groundIdx].x;
          npc.targetZ = npc.profile.grounds[npc.groundIdx].z;
          npc.phase = 'SAILING_TO_GROUNDS';
          npc.phaseTimer = 0;
        }
      }

      // 2. Smooth steering + collision avoidance from player boat, sibling NPCs & Cảng cá Quỳnh Lập pier
      let steerX = goalX - npc.x;
      let steerZ = goalZ - npc.z;
      const goalDist = Math.hypot(steerX, steerZ);
      if (goalDist > 0.1) {
        steerX /= goalDist;
        steerZ /= goalDist;
      }

      const dxP = npc.x - playerX;
      const dzP = npc.z - playerZ;
      const distP = Math.hypot(dxP, dzP);
      if (npc.phase !== 'RESCUING_PLAYER' && distP > 0.1 && distP < 30) {
        const weight = ((30 - distP) / 30) * 1.9;
        steerX += (dxP / distP) * weight;
        steerZ += (dzP / distP) * weight;
      }

      for (let j = 0; j < this.entries.length; j++) {
        if (i === j) continue;
        const other = this.entries[j];
        const dxO = npc.x - other.x;
        const dzO = npc.z - other.z;
        const distO = Math.hypot(dxO, dzO);
        if (distO > 0.1 && distO < 26) {
          const weight = ((26 - distO) / 26) * 1.65;
          steerX += (dxO / distO) * weight;
          steerZ += (dzO / distO) * weight;
        }
      }

      // Steer cleanly west of Cảng cá Quỳnh Lập Main Pier & Landmass
      if (npc.z > 80 && npc.x > -14) {
        steerX -= 2.2;
        steerZ -= 1.2;
      }

      if (desiredSpeed > 0.1 && (Math.abs(steerX) > 0.01 || Math.abs(steerZ) > 0.01)) {
        const desiredYaw = Math.atan2(-steerX, -steerZ);
        const yawErr = wrapAngleRad(desiredYaw - npc.yaw);
        const maxTurn = 0.62 * dt;
        npc.yaw = wrapAngleRad(npc.yaw + THREE.MathUtils.clamp(yawErr, -maxTurn, maxTurn));
      }

      npc.speed += (desiredSpeed - npc.speed) * (1 - Math.exp(-1.8 * dt));
      const fwdX = -Math.sin(npc.yaw);
      const fwdZ = -Math.cos(npc.yaw);
      npc.x += fwdX * npc.speed * dt;
      npc.z += fwdZ * npc.speed * dt;

      // 3. Wave riding (1-point heave when distant > 190m to save mobile CPU, 3-point pitch/roll when nearby)
      const camDist = camera.position.distanceTo(npc.root.position);
      const centerWave = getWaveHeightAndNormal(npc.x, npc.z, elapsedSeconds, waveIntensity);
      let pitch = 0;
      let roll = 0;
      if (camDist < 190) {
        const cosY = Math.cos(npc.yaw);
        const sinY = Math.sin(npc.yaw);
        const bowWave = getWaveHeightAndNormal(
          npc.x - sinY * 4.5,
          npc.z - cosY * 4.5,
          elapsedSeconds,
          waveIntensity,
        );
        const stbdWave = getWaveHeightAndNormal(
          npc.x + cosY * 1.9,
          npc.z - sinY * 1.9,
          elapsedSeconds,
          waveIntensity,
        );
        pitch = THREE.MathUtils.clamp(
          Math.atan2(bowWave.height - centerWave.height, 4.5) * 0.72,
          -0.26,
          0.26,
        );
        roll = THREE.MathUtils.clamp(
          Math.atan2(centerWave.height - stbdWave.height, 1.9) * 0.65,
          -0.3,
          0.3,
        );
      }

      npc.root.position.set(npc.x, centerWave.height - 0.08, npc.z);
      npc.root.rotation.set(pitch, npc.yaw, roll);

      // 4. Independent Night Fishing Lamps & Ocean Glow Disc (ZERO PointLights!)
      const targetPower = npc.lightOn ? 1 : 0;
      npc.lightPower += (targetPower - npc.lightPower) * (1 - Math.exp(-3.5 * dt));

      this.tempLampColor.copy(WARM_LAMP_COLOR).lerp(COOL_LAMP_COLOR, 0.3);
      npc.lampBulbMat.emissive.copy(this.tempLampColor);
      npc.lampBulbMat.emissiveIntensity = npc.lightPower * 3.0;

      const showHalos = npc.lightPower > 0.05;
      npc.rackHaloMat.opacity = npc.lightPower * (0.35 + 0.55 * nightFactor);
      for (const sp of npc.rackHalos) {
        sp.visible = showHalos;
      }

      const waterGlowAlpha = npc.lightPower * nightFactor * 0.65;
      if (waterGlowAlpha > 0.02) {
        npc.waterGlowDisc.visible = true;
        npc.waterGlowDisc.position.set(npc.x, centerWave.height + 0.12, npc.z);
        npc.waterGlowDisc.scale.set(40, 1, 40);
        npc.waterGlowMat.opacity = waterGlowAlpha;
      } else {
        npc.waterGlowDisc.visible = false;
      }

      // 5. Compact purse-seine ring during FISHING_LIGHT_NET (skip wave recalc if very far)
      if (npc.netVisible && camDist < 260) {
        const posArr = npc.netLinePosAttr.array as Float32Array;
        const ringR = 16.5;
        for (let k = 0; k < NPC_NET_RING_VERTS; k++) {
          const ang = (k / (NPC_NET_RING_VERTS - 1)) * Math.PI * 2;
          const rx = ground.x + Math.cos(ang) * ringR;
          const rz = ground.z + Math.sin(ang) * ringR;
          const ry = getWaveHeightAndNormal(rx, rz, elapsedSeconds, waveIntensity).height + 0.14;
          posArr[k * 3] = rx;
          posArr[k * 3 + 1] = ry;
          posArr[k * 3 + 2] = rz;
        }
        npc.netLinePosAttr.needsUpdate = true;
        npc.netLineGeo.setDrawRange(0, NPC_NET_RING_VERTS);
        npc.netLine.visible = true;
      } else {
        npc.netLine.visible = false;
      }

      // 6. Floating Nameplate distance visibility & scaling
      npc.nameplateSprite.visible = camDist <= NAMEPLATE_VISIBLE_DIST;
      if (npc.nameplateSprite.visible) {
        const scaleFactor = THREE.MathUtils.clamp(camDist / 58, 0.82, 2.2);
        npc.nameplateSprite.scale.set(5.2 * scaleFactor, 1.04 * scaleFactor, 1);
      }
    }

    // 7. Multi-turn Context-Aware Fisherman VHF Banter every ~70–115s (Host / Offline only!)
    if (this.banterHostEnabled) {
      this.banterTimerSec -= dt;
      if (this.banterTimerSec <= 0 && this.scheduledVhfQueue.length === 0) {
        this.banterTimerSec = 72 + Math.random() * 44;
        this.scheduleContextualBanter({
          weatherState,
          stormWarningSeconds,
          timeOfDayHours,
          isNight: nightFactor > 0.42,
          schoolReport: fishSystem.getRandomActiveSchoolReport(),
          topPriceSpecies: this.findTopPricedSpecies(),
        });
      }
    }
  }

  private scheduleContextualBanter(ctx: BanterContext): void {
    if (!this.onNpcVhfMessage || this.entries.length < 2) return;

    // Pick 3 distinct active NPC captains for a natural multi-turn radio exchange
    const shuffled = this.entries.map((e) => e.profile);
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
    const a = shuffled[0];
    const b = shuffled[1] ?? shuffled[0];
    const c = shuffled[2] ?? shuffled[0];

    // Weight script tags toward the current live ocean conditions
    const preferredTags: BanterScript['tag'][] = [];
    if (ctx.weatherState === 'STORM' || ctx.stormWarningSeconds > 0) {
      preferredTags.push('storm', 'storm');
    } else if (ctx.weatherState === 'RAIN') {
      preferredTags.push('rain', 'fish');
    } else if (ctx.isNight) {
      preferredTags.push('night', 'night', 'fish', 'market');
    } else {
      preferredTags.push('fish', 'market', 'general');
    }

    let pool = BANTER_SCRIPTS.filter(
      (s) => preferredTags.includes(s.tag) && s.id !== this.lastBanterScriptId,
    );
    if (pool.length === 0) {
      pool = BANTER_SCRIPTS.filter((s) => s.id !== this.lastBanterScriptId);
    }
    const chosen = pool[Math.floor(Math.random() * pool.length)];
    this.lastBanterScriptId = chosen.id;

    const lines = chosen.build(a, b, c, ctx);
    let cumulativeDelay = 0;
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) {
        // Natural 4–8 second pause between radio turns so players can read comfortably
        cumulativeDelay += 4.2 + Math.random() * 3.6;
      }
      this.scheduledVhfQueue.push({
        delaySec: cumulativeDelay,
        speaker: lines[i].speaker,
        text: lines[i].text,
        source: 'banter',
      });
    }
  }

  private dispatchVhfLine(speaker: NpcProfile, text: string): void {
    if (!this.onNpcVhfMessage) return;
    this.radioSeq++;
    this.onNpcVhfMessage({
      id: `npc_vhf_${Date.now()}_${this.radioSeq}`,
      playerId: speaker.id,
      displayName: speaker.displayName,
      boatCode: speaker.boatCode,
      text,
      timestamp: Date.now(),
      system: false,
    });
  }

  /** Returns Heading-Up Sonar blips marked `isNpc: true` for distinct golden-amber rendering. */
  public getSonarBlips(
    localX: number,
    localZ: number,
    localYaw: number,
    rangeMeters: number,
  ): SonarRemoteBoatBlip[] {
    if (this.entries.length === 0) return [];
    const blips: SonarRemoteBoatBlip[] = [];
    const cosY = Math.cos(localYaw);
    const sinY = Math.sin(localYaw);
    const rangeSq = rangeMeters * rangeMeters;

    for (let i = 0; i < this.entries.length; i++) {
      const npc = this.entries[i];
      const dx = npc.x - localX;
      const dz = npc.z - localZ;
      if (dx * dx + dz * dz > rangeSq) continue;

      const relRight = dx * cosY - dz * sinY;
      const relForward = -dx * sinY - dz * cosY;
      const relYaw = wrapAngleRad(npc.yaw - localYaw);

      blips.push({
        playerId: npc.profile.id,
        boatCode: npc.profile.boatCode,
        relRight,
        relForward,
        relYaw,
        lightOn: npc.lightOn,
        isNpc: true,
      });
    }
    return blips;
  }

  private createNpcBoat(profile: NpcProfile): NpcBoatEntry {
    // Cheap deep clone of scene hierarchy sharing ALL geometries & PBR CanvasTextures!
    const root = this.sharedTemplateRig.root.clone(true);
    const lampBulbMat = new THREE.MeshStandardMaterial({
      color: 0xfefce8,
      emissive: 0xfff0b3,
      emissiveIntensity: 0.15,
      roughness: 0.18,
      metalness: 0.05,
    });

    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
        if (obj.name.startsWith('fishing_lamp_bulb_')) {
          obj.material = lampBulbMat;
        }
      }
    });

    root.position.set(profile.spawnX, 0, profile.spawnZ);
    root.rotation.order = 'YXZ';
    root.rotation.y = profile.spawnYaw;
    this.scene.add(root);

    const nameplateTex = createNpcNameplateTexture(profile.boatCode, profile.displayName);
    const nameplateMat = new THREE.SpriteMaterial({
      map: nameplateTex,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    const nameplateSprite = new THREE.Sprite(nameplateMat);
    nameplateSprite.position.set(0, 5.15, 1.9);
    nameplateSprite.scale.set(5.2, 1.04, 1);
    nameplateSprite.renderOrder = 5;
    root.add(nameplateSprite);

    const rackHaloMat = new THREE.SpriteMaterial({
      map: this.sharedLampHaloTex,
      color: 0xffefbe,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const rackHalos: THREE.Sprite[] = [];
    for (const sideX of [-2.45, 2.45]) {
      const sp = new THREE.Sprite(rackHaloMat);
      sp.position.set(sideX, 3.05, 0.2);
      sp.scale.set(4.5, 2.4, 1);
      sp.visible = false;
      root.add(sp);
      rackHalos.push(sp);
    }

    const waterGlowMat = new THREE.MeshBasicMaterial({
      map: this.sharedWaterGlowTex,
      color: 0x5ff7e4,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    const waterGlowDisc = new THREE.Mesh(this.sharedWaterGlowGeo, waterGlowMat);
    waterGlowDisc.visible = false;
    waterGlowDisc.renderOrder = 2;
    this.scene.add(waterGlowDisc);

    const netLineGeo = new THREE.BufferGeometry();
    const netLinePosAttr = new THREE.BufferAttribute(new Float32Array(NPC_NET_RING_VERTS * 3), 3);
    netLinePosAttr.setUsage(THREE.DynamicDrawUsage);
    netLineGeo.setAttribute('position', netLinePosAttr);
    netLineGeo.setDrawRange(0, 0);
    const netLineMat = new THREE.LineBasicMaterial({
      color: 0xfb923c,
      transparent: true,
      opacity: 0.85,
    });
    const netLine = new THREE.Line(netLineGeo, netLineMat);
    netLine.frustumCulled = false;
    netLine.visible = false;
    this.scene.add(netLine);

    return {
      profile,
      root,
      lampBulbMat,
      x: profile.spawnX,
      z: profile.spawnZ,
      yaw: profile.spawnYaw,
      speed: 3.4,
      phase: profile.initialPhase,
      phaseTimer: 0,
      groundIdx: 0,
      targetX: profile.grounds[0].x,
      targetZ: profile.grounds[0].z,
      orbitAngle: 0,
      orbitDir: 1,
      lightOn: false,
      lightPower: 0,
      netVisible: false,
      nameplateSprite,
      nameplateTex,
      nameplateMat,
      rackHalos,
      rackHaloMat,
      waterGlowDisc,
      waterGlowMat,
      netLineGeo,
      netLinePosAttr,
      netLineMat,
      netLine,
    };
  }

  private disposeEntry(entry: NpcBoatEntry): void {
    this.scene.remove(entry.root);
    this.scene.remove(entry.waterGlowDisc);
    this.scene.remove(entry.netLine);

    // Do NOT dispose sharedTemplateRig geometries/textures here — only per-NPC resources!
    entry.lampBulbMat.dispose();
    entry.nameplateTex.dispose();
    entry.nameplateMat.dispose();
    entry.rackHaloMat.dispose();
    entry.waterGlowMat.dispose();
    entry.netLineGeo.dispose();
    entry.netLineMat.dispose();
  }

  public dispose(): void {
    while (this.entries.length > 0) {
      const removed = this.entries.pop();
      if (removed) this.disposeEntry(removed);
    }
    this.scheduledVhfQueue.length = 0;
    this.sharedTemplateRig.dispose();
    this.sharedLampHaloTex.dispose();
    this.sharedWaterGlowTex.dispose();
    this.sharedWaterGlowGeo.dispose();
  }
}
