# GAME_SPEC.md — Ngư Dân Biển Đông (Mô Phỏng Đánh Cá Lưới Vây 3D)

## 1. Tổng quan & Mục tiêu đồ họa
Trò chơi mô phỏng 3D về nghề đánh cá lưới vây khơi lấy cảm hứng từ ngư dân Biển Đông Việt Nam, chạy trực tiếp trên trình duyệt web.

- **Mục tiêu đồ họa:** **Biển 3D chân thực, ổn định, nâng cấp theo tầng**.
  - Giai đoạn 1–2: Mặt biển mở ngoài khơi (Gerstner 4 lớp đồng bộ CPU/GPU, 2 lớp detail normal map cuộn lệch hướng, bọt sóng FBM, phản chiếu bầu trời thực tế qua `PMREMGenerator`).
  - Giai đoạn 3 (Depth Hook): Giữ sẵn giao diện uniform/độ sâu đáy biển (`uWaterDepth` / depth texture hook) để kích hoạt hiệu ứng nước nông trong xanh, bọt vỗ bờ và chuyển sắc khi bổ sung địa hình đảo/cảng cá.

---

## 2. Cấu trúc thư mục chuẩn & Phiên bản công nghệ

Cấu trúc thư mục gốc cố định gồm 2 thư mục độc lập + hạ tầng Docker Compose:
- `client/` — Frontend 3D Web Game (Vite + React + TypeScript + Tailwind CSS + Three.js).
- `server/` — Backend Multiplayer & Cloud Save (**Java 21 + Quarkus 3.21.4 + Maven**).
- `docker-compose.yml` & `.env.example` — Hạ tầng cơ sở dữ liệu **PostgreSQL 16** (cổng `5435:5432`) & **Redis 7** (cổng `6380:6379`) chạy hoàn toàn trên Docker Desktop.

### Phiên bản thư viện thực tế đang cài (`client/package.json` / `node_modules`)
Mọi code ở các bước tiếp theo **bắt buộc** tuân thủ đúng API của các phiên bản sau:
- `three`: **0.174.0** (`@types/three`: `^0.174.0`)
- `vite`: **6.4.6**
- `react` / `react-dom`: **19.3.1**
- `typescript`: **5.9.3**
- `tailwindcss`: **4.3.5** (`@tailwindcss/vite`)

### Kiến trúc tách biệt `engine/` và `ui/` trong `client/src/`
```text
client/src/
├── engine/               # LÕI 3D THUẦN (Three.js, chạy độc lập ở 60 FPS)
│   ├── core/             # GameEngine.ts: Scene, Camera (Chase/Free), Loop, Resize, Dispose
│   ├── entities/         # BoatModel.ts (BoatVisualRig + mounts), FishSystem.ts (đàn cá AI 2 draw calls)
│   ├── multiplayer/      # RemoteBoatsManager.ts (nội suy 60 FPS, sóng Gerstner, đèn đĩa nhẹ, nameplate, lưới, đẩy mềm)
│   ├── physics/          # BuoyancySystem.ts (nổi 8-probe), BoatController.ts (lái), CollisionSystem.ts (va chạm 2D)
│   ├── systems/          # FishingLightSystem, PurseSeineSystem, EconomyResourceSystem, RescueSystem, UpgradeSystem, SaveSystem
│   ├── effects/          # WakeSystem.ts (vệt bọt chữ V + tia bọt mũi, 2 draw calls)
│   ├── environment/      # SkySystem.ts (24h + PMREM), OceanSystem.ts (GLSL + nước nông + Hull Mask), PortSystem.ts (Cảng cá Lạch Quèn)
│   └── utils/            # WaveMath.ts (Gerstner waves CPU/GPU đồng bộ 3-step + vùng cảng êm sóng)
├── network/              # Tầng giao tiếp Backend (ApiClient.ts REST + MultiplayerClient.ts WS 10Hz + VoiceChatClient.ts WebRTC VHF)
├── ui/                   # GIAO DIỆN HUD (React + Tailwind CSS)
│   ├── AuthModal.tsx     # Đăng nhập / Đăng ký Cloud (tùy chỉnh biển số tàu) & Chơi Offline
│   ├── DebugHUD.tsx      # Bảng kiểm thử DEV-only + chẩn đoán WS (bị strip sạch ở bản Production)
│   ├── LeaderboardModal.tsx # Bảng xếp hạng ngư dân Redis (Đại gia VNĐ & Vua đánh bắt kg, phím B)
│   ├── MaritimeHUD.tsx   # La bàn + chỉ đường cảng, đồng hồ, thời tiết, sinh tồn, VHF 16/Thoại, áp mạn [K], tay ga, lưới vây
│   ├── PortOverlay.tsx   # Giao diện cập cảng (Chợ bán cá, Tiếp tế & Sửa tàu, Xưởng nâng cấp + Lưu/Reset)
│   ├── SettingsModal.tsx # Cài đặt người chơi (Tài khoản Cloud, đồ họa, FPS, cảm ứng, âm lượng + VHF thoại, lưu/reset)
│   ├── SonarHUD.tsx      # Máy dò cá Sonar 2D Heading-Up góc trên phải (phím R, dải quét 200m–400m)
│   ├── TouchControls.tsx # Bộ điều khiển cảm ứng Mobile đa chạm (Tay ga dọc, Lái, Đèn/Lưới/Còi/VHF/Trao đổi/Cập cảng)
│   ├── TradeModal.tsx    # Giao diện trao đổi áp mạn 2 chiều an toàn (Tiền, Dầu, Đá, Cá từng loài)
│   └── VhfChat.tsx       # Hộp chat bộ đàm cộng đồng VHF Kênh 16 (phím T, khóa phím tàu khi gõ)
├── types/                # Kiểu dữ liệu dùng chung giữa Engine và UI
│   └── environment.ts
├── App.tsx               # Cầu nối vòng đời React -> mount/unmount GameEngine sạch sẽ
└── main.tsx
```

**Nguyên tắc bắt buộc:**
1. `engine/` không import React hay thao tác DOM ngoài container được truyền vào.
2. `ui/` chỉ tương tác với `engine/` qua API public và nhận telemetry (FPS) với tần suất giới hạn (~4Hz).
3. Mọi tài nguyên GPU (`BufferGeometry`, `Material`, `Texture`, `WebGLRenderTarget`, `PMREMGenerator`, `WebGLRenderer`, `OrbitControls`) phải được giải phóng đầy đủ trong `dispose()` để an toàn với React `StrictMode`.

---

## 3. Ngân sách hiệu năng (Performance Budget)

- **Mục tiêu tốc độ khung hình:** Giữ ổn định **55–60 FPS** trên GPU tích hợp (Intel Iris Xe / Apple M-series / AMD Radeon iGPU).
- **Lưới mặt biển (Ocean Mesh):** Tối đa **~65.000 vertices** — chuẩn hiện tại dùng lưới phẳng đều **`2000m × 2000m`**, **`256 × 256` segments** (`66.049` vertices, `cellSize = 7.8125m`), bám theo camera theo bước nhảy chẵn `cellSize` để triệt tiêu hiện tượng bơi đỉnh (vertex swimming).
- **Pixel Ratio:** Giới hạn `Math.min(window.devicePixelRatio, 2)`.
- **PMREM Environment Map:** Chỉ cập nhật lại khi góc mặt trời thay đổi vượt ngưỡng (`> 1.5°`) hoặc khi người dùng kéo thanh trượt giờ; **tuyệt đối không** bake lại PMREM mỗi frame.
- **Draw Calls (Giai đoạn 1):** ≤ 10 draw calls toàn khung cảnh.

---

## 4. Quy ước Hệ tọa độ Thế giới, Tàu & Đồng bộ Sóng CPU/GPU

- **Tỉ lệ:** `1 Three.js unit = 1 mét (m)`.
- **Hệ trục thế giới:** Right-Handed Y-Up (`+Y` hướng lên trời, mực nước tĩnh `y = 0`, `+X` Đông, `+Z` Nam, `-Z` Bắc).
- **Quy ước kích thước & hệ trục cục bộ của tàu cá lưới vây vỏ gỗ:**
  - **Kích thước thực tế:** Dài ~`16.0m`, rộng ~`4.2m`, chiều cao mạn ~`1.8m` (từ đường mớn nước thiết kế).
  - **Hướng trục cục bộ (`BoatVisualRig.root`):**
    - Mũi tàu (Bow): `-Z` (`z ≈ -8.0m`)
    - Đuôi tàu (Stern): `+Z` (`z ≈ +8.0m`)
    - Mạn phải (Starboard): `+X` (`x ≈ +2.1m`)
    - Mạn trái (Port): `-X` (`x ≈ -2.1m`)
    - Trục thẳng đứng: `+Y` hướng lên.
  - **Đường mớn nước thiết kế (`y = 0`):** Mặt phẳng `y = 0` trong không gian cục bộ của tàu trùng với đường mớn nước; phần đáy/sống tàu (keel) nằm ở `y` âm (`y ≈ -1.1m`), phần boong, thành be và cabin nằm ở `y` dương.
  - **Ngân sách mô hình tàu:** Dưới **8.000 tam giác**, dưới **25 draw calls**, tách lớp `BoatVisualRig` + `mounts` để sẵn sàng thay bằng file `.glb` Blender sau này mà không ảnh hưởng vật lý hay gameplay.
- **Đồng bộ Gerstner:** `WaveMath.ts` và `OceanSystem.ts` dùng chung tuyệt đối 4 lớp sóng `GERSTNER_WAVES`. Trên CPU, `getWaveHeightAndNormal(worldX, worldZ, time, waveIntensity)` thực hiện **3 vòng lặp xấp xỉ điểm bất động (fixed-point iteration)** để đảo độ dịch ngang `(dx, dz)`, đảm bảo phao và thân tàu bám khít bề mặt nước GPU không lệch pha.
- **Hệ thống Va chạm 2D (`CollisionSystem.ts`):** Mô hình **Multi-Circle 2D** gồm 3 hình tròn cục bộ ôm thân tàu dọc trục Z (Mũi `z = -5.4, r = 1.65`, Giữa `z = 0, r = 2.15`, Đuôi `z = +5.4, r = 1.95`), hỗ trợ 2 loại collider:
  - `tethered`: phao tiêu nổi có xích neo (văng lắc khi bị húc rồi trôi êm về vị trí neo, phản lực thực tế lên tàu 38 tấn).
  - `solid`: vật cản cứng cố định dạng hình tròn/hộp xoay OBB (đẩy chống chồng lấn + trượt tiếp tuyến cho cầu cảng, đảo và đá ngầm ở GĐ3).

---

## 5. Lộ trình 6 Giai đoạn Phát triển

### Giai đoạn 1: Biển & Tàu (Nền tảng Core 3D — HOÀN THÀNH)
- [x] Khởi tạo `client/` + `server/` (trống), `GAME_SPEC.md`, `PROGRESS.md`.
- [x] Mặt biển 3D chuẩn hóa (`2000m × 2000m`, `256 × 256`, snap `cellSize`, Gerstner 3-step CPU/GPU, 2 lớp detail normal, bọt FBM, phản chiếu PMREM, Hull Mask chống nước xuyên khoang) + Bầu trời động 24h + Debug HUD.
- [x] Mô hình tàu đánh cá vỏ gỗ miền Trung PBR phong hóa (`BoatModel.ts`), vật lý nổi 8 điểm có lực nổi dự trữ sóng bão (`BuoyancySystem.ts`), tay ga tàu thủy & động lực học lái (`BoatController.ts`), camera Bám tàu/Tự do (`C`), vệt bọt chữ V & bọt mũi (`WakeSystem.ts`), HUD Hàng hải (`MaritimeHUD.tsx`).

### Giai đoạn 2: Đánh đèn & Lưới vây (Core Gameplay Loop — HOÀN THÀNH)
- [x] Hệ thống giàn đèn cao áp chiếu biển ban đêm (khởi động metal-halide, halo sprite, quầng sáng xuyên nước & specular trên shader mặt biển, chu kỳ ngày/đêm tự động).
- [x] Máy dò cá (Sonar 2D Heading-Up góc phải, phím `R`, hiển thị vòng lưới trực tiếp) & đàn cá AI miền Trung (tránh động cơ nhanh, tụ đèn nổi sát mặt nước quẫy bạc ban đêm, 2 draw calls).
- [x] Cơ chế thả phao đầu lưới (`F`), chạy vòng vây tối đa `240m`, khép vòng rút chì & kéo tời thu hoạch cá (Ray-Casting 20 điểm mẫu/đàn), quản lý Hầm cá `2.000 kg` và bảng tổng kết mẻ lưới.

### Giai đoạn 3: Cảng cá & Kinh tế (HOÀN THÀNH)
- [x] Địa hình đảo/bến cảng cá miền Trung (`Cảng cá Lạch Quèn`, cầu tàu 46m, hải đăng volumetric đêm, đạo cụ đời thực, va chạm cứng `solid`, cập cảng `[E]`) & kích hoạt tầng nước nông ven bờ + bọt sóng FBM + vũng cảng êm sóng (`WaveMath.ts` & `OceanSystem.ts`).
- [x] Kinh tế nghề biển & sinh tồn (`EconomyResourceSystem.ts`): chợ cá biến động giá 06:00, dầu diesel, đá lạnh & độ tươi cá, độ bền vỏ tàu, tiếp tế/sửa chữa tại `PortOverlay.tsx`.
- [x] Cứu hộ hàng hải 3D (`RescueSystem.ts`): Bộ đàm VHF Kênh 16, tàu `SAR-37` đèn cam xoay tiếp dầu tại chỗ hoặc móc dây cáp parabol 3D lai dắt thật trên sóng về cảng (sẵn API `attachTowTarget`/`detachTow` cho Multiplayer GĐ5).
- [x] Xưởng nâng cấp 5 hạng mục × 4 cấp (`UpgradeSystem.ts`: Động cơ, Giàn đèn, Lưới & Tời, Hầm cá & Cách nhiệt, Radar Sonar & Bình dầu — kèm phản hồi 3D radar xoay nóc cabin, ánh đèn & vệt bọt) và Lưu/Tải tiến độ chuẩn DTO (`SaveSystem.ts`, `PlayerSaveData` `schemaVersion: 1`, key `ngudan_lachquen_save_v1`, auto-save & reset an toàn 2 bước).

### Giai đoạn 4: Thời tiết, Âm thanh & Mobile (HOÀN THÀNH)
- [x] Thời tiết động (`WeatherSystem.ts`: 4 trạng thái Biển êm/Gió vừa/Mưa rào/Giông bão nội suy mượt, dự báo bão 45s, mưa 3D 1 draw call, chớp sét trực tiếp trên `SkySystem`) + tách Menu `⚙️ Cài đặt [Esc]` và khóa `DebugHUD` bản production (`import.meta.env.DEV`).
- [x] Hệ thống âm thanh Web Audio tổng hợp chân thực (`AudioSystem.ts`: máy diesel phình phịch, sóng/gió, mưa êm 1350 Hz, sấm 2 lớp nổ đanh + rền trầm, tời lưới, còi hơi giữ phím `H`, va chạm, cầu dao đèn, VHF, chợ cá, Sonar ping + bộ giới hạn chống méo & cài đặt âm lượng).
- [x] Điều khiển cảm ứng đa chạm (`TouchControls.tsx`, 1 ngón xoay camera + 2 ngón pinch zoom), giao diện responsive PC & Mobile (thu gọn Sonar, Modal cuộn mượt, gợi ý xoay ngang không chặn chơi) & tối ưu 350 hạt mưa trên di động.

### Giai đoạn 5: Multiplayer Backend (`server/` — HOÀN THÀNH)
- **Hạ tầng Docker Desktop & Cloud Free-Tier (`docker-compose.yml`, `server/Dockerfile`, `client/.env.example`):**
  - Local Dev: `postgres:16-alpine` (`ngudan_db`, cổng `5435:5432`, volume `pg_data`) + `redis:7-alpine` (cổng `6380:6379`, volume `redis_data`), cả hai có `healthcheck`.
  - Cloud Deploy: `server/Dockerfile` multi-stage Java 21 tối ưu RAM thấp (`-Xms128m -Xmx320m -XX:+UseSerialGC`, đọc biến `$PORT`), `application.properties` hỗ trợ `DB_URL` (Neon SSL), `REDIS_URL` (Upstash `rediss://`), `CORS_ORIGINS`, và `client/.env.example` cấu hình `VITE_API_URL`.
- **Cấu trúc Backend `server/` (Java 21 + Quarkus 3.21.4 + Maven):**
  - `entity/`: `PlayerEntity` (`players`: `id`, `username`, `displayName`, `passwordHash`, `boatCode`, `createdAt`, `lastLoginAt`), `PlayerSaveEntity` (`player_saves`: `player_id` FK unique, `save_json` TEXT, `money`, `total_fish_caught_kg`, `updated_at`).
  - `service/`: `SessionService` (Redis token 32-byte hex `session:<token> -> playerId`, TTL 7 ngày + đếm `online_players`), `SaveValidationService`, `WorldClockService` (đồng hồ 24h 12 phút/ngày + chu kỳ thời tiết & cảnh báo bão 45s dùng chung), `VhfChatService` (lịch sử 20 tin Redis List `vhf:chat:recent`), `LeaderboardService` (Redis ZSET `lb:money` & `lb:catch_kg` tự hydrate từ PostgreSQL khi `@Startup`), `EconomyService` (xác thực chống gian lận giá cá/tiếp tế/nâng cấp/cứu hộ + khóa `money`/`upgrades` trên `PUT /api/player/save`), `TradeService` (giao dịch áp mạn nguyên tử `@Transactional`).
  - `resource/`: `GET /api/health`, `POST /api/auth/register|login|logout`, `GET|PUT /api/player/save`, `POST /api/player/save/reset`, `GET /api/leaderboard`, `POST /api/economy/sell|refill|upgrade|rescue`.
  - `ws/` (**Giao thức WebSocket `/ws/world?token=<authToken>`**):
    - Xác thực qua Redis session (mã đóng `4001` token sai/hết hạn, `4002` trùng tab mới thay thế tab cũ).
    - Client gửi `STATE` (10 Hz + tức thời khi bật đèn/thả lưới), `HORN`, `CHAT_SEND` (rate-limit 1.5s, tối đa 160 ký tự), tín hiệu WebRTC (`VOICE_OFFER`, `VOICE_ANSWER`, `VOICE_ICE`, `VOICE_SPEAKING`) và luồng giao dịch áp mạn (`TRADE_*`).
    - Server phát `WORLD_SNAPSHOT` (10 Hz bất tử qua `ScheduledExecutorService`, kèm `seq`, `timeOfDay`, `weather`, `weatherNext`, `stormWarningSec`, `onlineCount`), `CHAT_HISTORY` (lúc `onOpen`) + sự kiện tức thời `PLAYER_JOIN`, `PLAYER_LEAVE`, `PLAYER_HORN`, `CHAT_MSG` (kèm tin hệ thống tàu ra khơi / cảnh báo bão / bán mẻ lớn `>= 500 kg`), `VOICE_*`, `TRADE_*`.
- [x] **Bước 6A / 6A.5:** Hạ tầng Docker PostgreSQL/Redis, Backend Java 21 Quarkus (Auth Bcrypt + Redis Session + Cloud Save Sync + tách biệt tuyệt đối Save Offline & Cloud, khởi tạo tài khoản mới Cấp 1 từ Server).
- [x] **Bước 6B / 6B.5 / 6B.7:** WebSocket `/ws/world` đồng bộ thời gian thực 10Hz nhiều tàu trên biển (`WorldRoomRegistry` unproxied `WebSocketConnection` + `ScheduledExecutorService` bất tử + bộ đếm chẩn đoán TX/RX/Seq).
- [x] **Bước 6C:** Chat bộ đàm VHF Kênh 16 (Redis List 20 tin, rate-limit 1.5s, tin hệ thống, `[T]`), Bảng xếp hạng Redis Sorted Set (`lb:money`, `lb:catch_kg`, `[B]`), xác thực kinh tế chống gian lận phía Server (`/api/economy/*`, khóa `money`/`upgrades` trên `/api/player/save`, `/api/player/save/reset`) & `server/Dockerfile` + `client/.env.example` sẵn sàng deploy Cloud free-tier.
- [x] **Bước 6D:** Bộ đàm thoại VHF Mic/Loa WebRTC P2P chống ồn cho 10 tàu (Push-to-Talk `[V]` + mở mic liên tục, lọc dải `300–3200 Hz` + Compressor, tự hạ nền game 20% chống vọng, giới hạn 3 người nói gần nhất, suy giảm theo khoảng cách `300m–1200m`) & Trao đổi áp mạn giữa 2 tàu (`[K]` trong `<= 40m`, thực thi `@Transactional` nguyên tử trên PostgreSQL, tự hủy khi trôi xa `> 75m`).

### Giai đoạn 6: Tối ưu hóa & Triển khai
- [ ] LOD, InstancedMesh, nén tài nguyên (Draco/KTX2) và đóng gói triển khai production.
