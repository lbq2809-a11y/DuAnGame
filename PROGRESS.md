# PROGRESS.md — Nhật ký Tiến độ Dự án

## Giai đoạn 1 — Bước 1: Khởi tạo dự án & Mặt biển chân thật
- [x] Cấu trúc dự án chuẩn `client/` (Vite + React + TypeScript + Tailwind CSS + Three.js) và `server/` (trống cho Giai đoạn 5).
- [x] Tạo tài liệu kiến trúc `GAME_SPEC.md` và theo dõi tiến độ `PROGRESS.md`.
- [x] Xây dựng module sóng Gerstner 4 lớp dùng chung (`client/src/engine/utils/WaveMath.ts`).
- [x] Xây dựng mặt biển Shader (`client/src/engine/environment/OceanSystem.ts`) với SSS, Fresnel, Specular, Foam và Fog chân trời.
- [x] Xây dựng bầu trời & ánh sáng động 24h (`client/src/engine/environment/SkySystem.ts`): bình minh, trưa, hoàng hôn, đêm trăng & sao.
- [x] Xây dựng lõi `GameEngine.ts` với `ACESFilmicToneMapping`, `OrbitControls`, `ResizeObserver`, `dispose()` sạch cho React `StrictMode`.
- [x] Xây dựng `DebugHUD.tsx` (FPS counter + bảng thu gọn gồm thanh trượt Giờ trong ngày 0–24h & Độ mạnh sóng 0.2–2.0).

## Giai đoạn 1 — Bước 1.5: Kiểm toán & Gia cố nền móng kỹ thuật
- [x] **Chuẩn hóa cấu trúc & `GAME_SPEC.md`**: Chốt cứng `client/` và `server/` (trống); ghi rõ phiên bản cài đặt thực tế (`three 0.174.0`, `vite 6.4.6`, `react 19.3.1`, `typescript 5.9.3`), ngân sách hiệu năng (~65k vertices, lưới `2000m × 2000m`, `256 × 256` segments, 55–60 FPS iGPU), mục tiêu đồ họa phân tầng có depth hook cho GĐ3, và rút gọn ghi chú Backend GĐ5 còn 3 dòng.
- [x] **Chống lệch pha Gerstner CPU/GPU (`WaveMath.ts`)**: Nâng cấp `getWaveHeightAndNormal` lên vòng lặp xấp xỉ điểm bất động **3 bước** đảo dịch chuyển ngang `(dx, dz)` trước khi lấy `height` và `normal`.
- [x] **Phao kiểm thử tạm thời (`GameEngine.ts`)**: Đặt Debug Buoy bán kính `1m` tại `(0, 0)` có vạch mớn nước & cột báo nghiêng cập nhật mỗi frame bằng `getWaveHeightAndNormal` để kiểm tra bám sóng trực quan.
- [x] **Chống bơi đỉnh mặt biển (`OceanSystem.ts`)**: Chuẩn hóa lưới đều `2000m × 2000m`, `256 × 256` segments (`cellSize = 7.8125m`), snap vị trí lưới theo `Math.floor(camera.position / cellSize) * cellSize` và tính sóng Gerstner hoàn toàn theo `worldPos = (modelMatrix * vec4(position, 1.0)).xyz`.
- [x] **Nâng cấp Fragment Shader & PMREM (`OceanSystem.ts`, `SkySystem.ts`)**:
  - Sinh normal map lặp liền mạch bằng `CanvasTexture` (`256×256`, mipmapped) và cuộn 2 lớp lệch hướng/tốc độ trộn vào normal Gerstner.
  - Bọt sóng dùng FBM 5-octave domain-warped nhân với độ dốc/đỉnh sóng tạo mảng bọt loang lổ tự nhiên.
  - Phản chiếu bầu trời thực tế qua `PMREMGenerator` CubeUV Environment Map, chỉ cập nhật lại khi góc mặt trời đổi > `1.5°` (không render PMREM mỗi frame).
- [x] **Kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript & đóng gói thành công.

---

## Giai đoạn 1 — Bước 2A: Dựng mô hình tàu cá lưới vây 3D & Chuẩn hóa hệ tọa độ tàu
- [x] **Chuẩn hóa hệ tọa độ tàu (`GAME_SPEC.md`)**: Kích thước thực tế `16m × 4.2m × 1.8m`, mũi `-Z`, đuôi `+Z`, mạn phải `+X`, mạn trái `-X`, đường mớn nước thiết kế `y = 0`, đáy sống tàu `y ≈ -1.1m`.
- [x] **Kiến trúc tách lớp `BoatVisualRig` (`client/src/engine/entities/BoatModel.ts`)**: Tách `root`, `mounts` (`buoyancyPoints` 4 điểm chính + 4 điểm phụ, `propeller`, `netStern`, `lightEmissiveMeshes`), `update(dt, time)`, `dispose()` và hỗ trợ `externalModel` để thay thế bằng file `.glb` Blender sau này không ảnh hưởng vật lý.
- [x] **Dựng hình chi tiết tàu cá vỏ gỗ miền Trung (~6.300 tam giác, 22 draw calls)**:
  - Thân tàu vỏ gỗ tạo hình cong thuôn (`BufferGeometry` lofted đáy V, mũi vươn cao, đuôi bầu vuông), sơn chống hà đỏ nâu dưới `y = 0`, thân xanh dương đậm kèm chỉ trắng/đỏ, vẽ cặp **mắt tàu** truyền thống & số hiệu **`NA-90268-TS`** bằng `CanvasTexture` sắc nét không lật ngược ở cả 2 mạn.
  - Boong ván gỗ `CanvasTexture` + bump map, thành be gỗ & 6 bích buộc dây, 2 nắp hầm cá phía mũi, cabin lái sơn kem + mái xanh + kính tối màu phản chiếu, ống khói sắt diesel, cột ăng-ten/radar, đèn hành trình hàng hải (đỏ/xanh lá/trắng), 2 phao cứu sinh cam.
  - Chi tiết nghề lưới vây: giàn thép vươn 2 bên mạn gắn 8 chụp & bóng đèn cao áp (`lightEmissiveMeshes`), tời kéo lưới giữa boong, đống lưới vây xanh-nâu cuộn gọn kèm phao nổi ở đuôi tàu, chân vịt + bánh lái dưới đáy, lá cờ đỏ sao vàng bay nhẹ theo gió.
- [x] **Đổ bóng & Tích hợp kiểm thử (`SkySystem.ts`, `GameEngine.ts`)**: Bật `PCFSoftShadowMap` (`1024×1024`) tập trung quanh thân tàu, đặt tàu tại `(0, 0, 0)` hướng mũi `-Z` (tạm nhấp nhô trục Y theo `getWaveHeightAndNormal(0, 0, time)` chưa nghiêng 4 điểm), dịch `Debug Buoy` bán kính `1m` sang `(14, 0, 0)` làm thước đo tỷ lệ.
- [x] **Kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 1 — Bước 2A.5: Nâng cấp đồ họa PBR phong hóa, tỷ lệ tàu & ánh sáng chân thật
- [x] **IBL & Vật liệu PBR phong hóa (`BoatModel.ts`, `SkySystem.ts`)**:
  - Gán `scene.environment` PMREM CubeUV với `scene.environmentIntensity` động (`0.55–0.78`) và `envMapIntensity` cân chỉnh (`0.55–0.95`) để vỏ gỗ, kính, kim loại và mặt biển cùng hòa một bầu trời.
  - Thân tàu dùng bộ `CanvasTexture` đầy đủ (`map` + `roughnessMap` + `bumpMap`): ghép ván gỗ ngang, rêu & vệt muối dọc mớn nước, vết rỉ sét chảy từ lỗ thoát nước, sờn sơn do lốp chống va; vùng ướt gần mặt nước bóng (`roughness ~0.24`), phần sơn khô phía trên lì (`roughness ~0.76–0.86`).
  - Cabin đổi sang trắng ngà cũ có vệt mưa/ố chân tường & dưới mái; xây khung cửa kính gỗ dày lõm vào trong kết hợp buồng lái tối mờ bên trong sau lớp kính tối phản chiếu (`roughness 0.08`, `metalness 0.2`, `opacity 0.72`).
- [x] **Dáng tàu & Chi tiết đời thực (~11.800 tam giác < 14.000)**:
  - Sống mũi cong vút cao hơn, sheer line uyển chuyển hơn kèm 2 đường gờ chống va gỗ tối dày dọc mạn.
  - Kính buồng lái nghiêng ngược về trước kiểu tàu cá thật, mái che nắng vươn dài trước/sau có thanh chống sắt, bậc cửa ra vào, lan can tay vịn nóc cabin, ống khói bọc lưới chống nóng ám khói đen ở miệng.
  - Chi tiết nhận diện tàu cá Việt Nam: 10 lốp xe cũ đen nhám treo dọc 2 bên mạn, hệ dây cáp thép căng chéo từ cột buồm ra mũi/giàn đèn/đuôi, đống lưới vây dựng lại thành 5 lớp nếp gấp mắt cáo (`map` + `bumpMap`) kèm chuỗi 22 phao nổi tròn gọn gàng, 3 sọt nhựa đựng cá xếp chồng và cuộn dây thừng neo ở mũi tàu.
- [x] **Mớn nước & Vòng bọt tiếp xúc (`BoatModel.ts`)**: Hạ mớn nước sâu hơn `0.35m` để gần như toàn bộ sơn đỏ chống hà chìm dưới nước; thêm vòng bọt tiếp xúc `waterline_contact_foam` quanh biên dạng thân tàu ở `y = 0` bằng shader FBM mềm chuyển động nhẹ và đồng bộ ánh sáng ngày/đêm.
- [x] **Cân chỉnh ánh sáng ban ngày & Xóa vệt đỏ chân trời hoàng hôn (`SkySystem.ts`, `OceanSystem.ts`, `GameEngine.ts`)**:
  - Tinh chỉnh `toneMappingExposure` (`0.68` ban ngày -> `1.04` ban đêm) và thông số `Sky` để bầu trời ban ngày xanh biển tự nhiên, không cháy trắng; nâng shadow map lên `2048×2048` với `normalBias = 0.045`.
  - Làm mượt Fresnel ở góc nhìn xa, nén nhẹ đỉnh HDR từ PMREM gần chân trời và hòa `FogExp2` sớm hơn ở cự ly xa để triệt tiêu vệt đỏ cam gắt lúc hoàng hôn.
- [x] **Bảo toàn `mounts` & Kiểm tra build**: Giữ nguyên toàn bộ `mounts` (`buoyancyPoints`, `propeller`, `netStern`, `lightEmissiveMeshes`) + `externalModel`; `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 1 — Bước 2B: Vá ngoại hình tàu & Vật lý nổi đa điểm có quán tính
- [x] **Vá 2 chi tiết nhỏ trong `BoatModel.ts`**:
  - Dời toàn bộ lốp chống va (`TIRE_FENDER_STATIONS = [0.46, 0.58, 0.70, 0.82]`) cùng vệt cọ sơn về đoạn giữa–đuôi mạn, để trống hoàn toàn vùng mũi với **mắt tàu** và số hiệu **`NA-90268-TS`**.
  - Tinh chỉnh vòng bọt tiếp xúc `waterline_contact_foam` tìm chính xác nửa chiều rộng tại `y = 0` (binary search), bo tròn góc đuôi tàu khép kín bằng pháp tuyến mượt và làm mờ alpha mềm trước mép lưới để loại bỏ tam giác trắng thừa ở đuôi.
- [x] **Module vật lý nổi đa điểm (`client/src/engine/physics/BuoyancySystem.ts`)**:
  - Tách độc lập pose ngang `(x, z, yaw)` bên ngoài khỏi trạng thái nổi `(y, vy, pitch, roll, pitchVel, rollVel)`.
  - Tính lực nổi Archimedes + giảm chấn thủy động lực tại toàn bộ **8 điểm `mounts.buoyancyPoints`** dùng `WaveMath.getWaveHeightAndNormal`, cân trọng số thể tích để tàu đứng cân tuyệt đối trên biển êm và chìm đúng phần sơn đỏ chống hà.
  - Mô-men quay chuẩn quy ước tay phải (`tauX += -lz * pointFy`, `tauZ += lx * pointFy`), mô-men tự cân bằng tâm khuynh, giảm chấn góc riêng cho `pitch`/`roll` (chu kỳ lắc ngang đầm ~3.5s của tàu gỗ ~38 tấn), giới hạn góc an toàn (`pitch ±22°`, `roll ±28°`), áp dụng góc theo Euler `'YXZ'` và chạy **fixed sub-stepping `1/120s`** (`dt <= 0.05s`).
- [x] **Tích hợp & Công cụ kiểm thử Debug HUD (`GameEngine.ts`, `DebugHUD.tsx`, `App.tsx`)**:
  - Giữ nguyên `OrbitControls`; thêm thanh trượt **Hướng tàu (0–360°)**, checkbox **Hiện điểm nổi (Debug)** (mặc định TẮT, đổi màu xanh dương khi ngập / xanh lá khi nổi) và dòng số liệu `Heave (m) | Pitch (°) | Roll (°)`.
  - Giải phóng sạch tài nguyên `BuoyancySystem` trong `dispose()`.
- [x] **Kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 1 — Bước 2B.5: Sửa lỗi chìm/lụt tàu ở sóng 2.0 & Chống nước xuyên lòng tàu
- [x] **Cân bằng lại 8 điểm nổi (`BoatModel.ts`)**: Sắp xếp đối xứng 8 `buoyancyPoints` quanh trọng tâm dọc `z = 0` (`bow`/`stern` tại `±6.4m`, cặp vai tại `±3.6m`, cặp giữa tại `0.0m`) để sức nổi mũi (`0.365`) và đuôi (`0.365`) cân bằng tuyệt đối.
- [x] **Lực nổi dự trữ phi tuyến & Giảm chấn tương đối theo mặt sóng (`BuoyancySystem.ts`)**:
  - Nâng cấp lực đẩy nổi thành `k1 * s + k2 * max(0, s - EQUILIBRIUM_DRAFT)²` (nới trần `MAX_EFFECTIVE_SUBMERSION = 5.5m`) để tàu giữ đúng vạch mớn nước đỏ ở sóng êm `0.2×`, đồng thời trồi mạnh cưỡi lên đỉnh sóng bão `2.0×`.
  - Tính vận tốc dâng của mặt sóng `waveVy` bằng sai phân hữu hạn theo `time` và áp dụng giảm chấn theo vận tốc tương đối `relativeVy = pointVy - waveVy`, triệt tiêu tình trạng lực cản kéo tụt tàu khi đỉnh sóng lớn dâng nhanh.
- [x] **Hull Mask trong Fragment Shader (`OceanSystem.ts`, `GameEngine.ts`)**:
  - Truyền `uBoatInvMatrix` (`boat.root.matrixWorld` nghịch đảo cập nhật mỗi frame sau `BuoyancySystem.update()`) và `uBoatMaskEnabled` vào shader mặt biển.
  - Khớp chính xác đường cong nửa chiều rộng & chiều cao thân tàu (`isInsideBoatHull`, trừ lùi `0.14m` độ dày vỏ gỗ) để `discard;` mọi pixel nước nằm trong lòng khoang/boong mà không cắt hụt mặt nước xung quanh bên ngoài mạn tàu.
- [x] **Kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 1 — Bước 2C: Điều khiển lái tàu thực tế, Camera bám tàu, Vệt bọt sóng & HUD Hàng hải (**HOÀN THÀNH GIAI ĐOẠN 1**)
- [x] **Động lực học lái tàu thủy (`client/src/engine/physics/BoatController.ts`, `BoatModel.ts`, `BuoyancySystem.ts`)**:
  - Cơ chế tay ga tàu thủy 5 nấc (Marine Engine Order Telegraph: `LÙI -0.4` → `MO 0` → `1/3` → `2/3` → `HẾT GA 1.0`) qua `W/S` hoặc `↑/↓`, về Mo nhanh bằng `X`/`Space`; bánh lái `A/D` (`←/→`) bẻ mượt và tự trả lái êm.
  - Vật lý tàu gỗ 16m (~38 tấn): tối đa `6.0 m/s` (~11.7 knots), lùi `-2.0 m/s`, độ trễ tăng tốc máy diesel, lực cản nước bậc hai, hiệu lực bánh lái phụ thuộc dòng chảy/dòng đẩy chân vịt, độ trôi ngang nhẹ khi ôm cua và truyền mô-men nghiêng cua (turning heel) + nâng mũi nhẹ theo tốc độ vào `BuoyancySystem`.
  - Tách trục `mounts.propeller` (chân vịt đồng quay theo ga/tốc độ) và `mounts.rudder` (bánh lái xoay ±32° theo lệnh lái).
- [x] **Vệt bọt chân vịt & Bọt rẽ mũi (`client/src/engine/effects/WakeSystem.ts` — đúng 2 draw calls)**:
  - Dải vệt bọt đuôi chữ V (`112` đốt ring-buffer) bám sát độ cao sóng `getWaveHeightAndNormal`, tỏa rộng dần và tan mềm theo tuổi thọ, đồng bộ ánh sáng ngày/đêm & sương mù.
  - Hệ hạt bọt rẽ mũi (`120` hạt `THREE.Points`) bắn nhẹ hai bên mũi khi tốc độ tiến > 3 knots và cắt sóng.
- [x] **Camera bám tàu, Bóng đổ bám tàu & 5 Phao tiêu luồng (`GameEngine.ts`, `SkySystem.ts`)**:
  - 2 chế độ Camera chuyển bằng phím `C` (mặc định **Bám tàu** có độ trễ cua mượt, hỗ trợ kéo chuột xoay tự do + zoom `12m–45m` + tự trượt nhẹ về sau lái; chế độ **Tự do** `OrbitControls` tự bám theo tọa độ tàu đang chạy).
  - Bóng đổ `DirectionalLight` (`2048×2048`) bám theo `(x, z)` tàu ở mọi cự ly.
  - Bố trí 5 phao tiêu luồng đỏ/xanh ở khoảng cách `45m–245m` phía trước nhấp nhô theo sóng để thử tốc độ và lượn slalom.
- [x] **Giao diện HUD Hàng hải (`client/src/ui/MaritimeHUD.tsx`, `DebugHUD.tsx`, `App.tsx`)**:
  - Thanh La bàn hàng hải (`000°–359°`, 8 hướng Việt hóa `B/ĐB/Đ/ĐN/N/TN/T/TB`) phía trên giữa; đồng hồ tốc độ (`knots` + `m/s`), tay ga Telegraph 5 nấc và thanh góc bánh lái ở góc dưới phải; bảng gợi ý phím thu gọn + nút đổi Camera ở góc dưới trái; lược bỏ thanh trượt hướng tàu cũ trong `DebugHUD` (cập nhật HUD ~10Hz).
- [x] **Kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 1 — Bước 2C.5: Hệ thống Va chạm 2D Multi-Circle & Phao tiêu vật lý
- [x] **Cập nhật `GAME_SPEC.md`**: Bổ sung quy ước Docker Desktop (`docker-compose.yml` cho PostgreSQL + Redis, không cài trực tiếp lên Windows) ở Giai đoạn 5 và quy ước va chạm 2D Multi-Circle (`tethered` + `solid`).
- [x] **Module Va chạm 2D (`client/src/engine/physics/CollisionSystem.ts`)**:
  - 3 hình tròn cục bộ ôm thân tàu (Mũi `z = -5.4, r = 1.65`, Giữa `z = 0, r = 2.15`, Đuôi `z = +5.4, r = 1.95`) quy đổi thế giới theo `(x, z, yaw)`.
  - **`tethered` (Phao tiêu có xích neo)**: Đẩy phao văng ra khỏi vỏ tàu kèm lực nghiêng lắc mạnh theo hướng bị húc, rồi lò xo dây neo + lực cản nước kéo phao trôi êm về vị trí neo ban đầu và tắt dần độ lắc; phản lực hợp lý giữa tàu 38 tấn và phao ~320kg (giảm nhẹ tốc độ, xoay mũi `yawImpulse` nhẹ, rung nhẹ góc `pitch`/`roll`).
  - **`solid` (Vật cứng cố định — circle & OBB box)**: Xử lý đẩy chống chồng lấn + trượt tiếp tuyến (sliding response) và giảm tốc thành phần pháp tuyến sẵn sàng cho cầu cảng/đảo ở Giai đoạn 3.
- [x] **Tích hợp & Kiểm thử trực quan (`BoatController.ts`, `BuoyancySystem.ts`, `GameEngine.ts`)**:
  - Nối phản hồi va chạm vào `BoatController.applyCollisionResponse()` và xung rung lắc tức thời vào `BuoyancySystem.applyImpactImpulse()`.
  - 5 phao tiêu luồng đỏ/xanh cập nhật tọa độ `(x, z)` thực và góc nghiêng tổng hợp (sóng `getWaveHeightAndNormal` + độ nghiêng va chạm).
  - Gắn chung hiển thị vòng tròn wireframe va chạm (tàu + phao) vào checkbox **"Hiện điểm nổi (Debug)"** có sẵn trong `DebugHUD` và `dispose()` đầy đủ.
- [x] **Kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 2 — Bước 3A: Hệ thống Đèn cao áp đánh cá ban đêm & Chu kỳ ngày/đêm tự động
- [x] **Chu kỳ ngày/đêm tự động & Đồng hồ hàng hải (`GameEngine.ts`, `MaritimeHUD.tsx`, `DebugHUD.tsx`)**:
  - Thời gian trong game trôi tự động (`24 / 720` giờ/giây — 1 ngày game = 12 phút thực), khởi đầu lúc **`17:15`** (xế chiều chuẩn bị hoàng hôn & đánh đèn đêm).
  - Thêm nút **Tạm dừng / Đang dừng** chu kỳ thời gian và nút chọn nhanh `Sáng 07:00`, `Trưa 12:00`, `Hoàng hôn 17:45`, `Đêm 22:30` trong `DebugHUD` (giữ nguyên bộ lọc góc PMREM > 1.5° chống giật khung hình).
  - Hiển thị đồng hồ trực tiếp kèm biểu tượng Mặt Trời/Mặt Trăng (`21:45 · ĐÊM`) ngay trên thanh La bàn `MaritimeHUD`.
- [x] **Hệ thống Đèn cao áp đánh cá (`client/src/engine/systems/FishingLightSystem.ts`, `BoatModel.ts`)**:
  - Bật/tắt bằng phím **`L`** hoặc nút `ĐÈN: BẬT / TẮT [L]` trên `MaritimeHUD` kèm hiệu ứng khởi động đèn metal-halide thật (nháy kích mồi rồi sáng ấm tăng mượt trong ~1.25s).
  - Kích sáng 8 bóng `mounts.lightEmissiveMeshes` + 8 sprite quầng sáng mềm (1 `CanvasTexture` radial gradient dùng chung, `AdditiveBlending`), 2 `PointLight` không đổ bóng rọi ấm boong gỗ/lưới/cabin, và tự động bật đèn nội thất cabin vàng ấm khi trời tối (`hour < 5.5` hoặc `hour > 18.5`).
  - Xuất sẵn trạng thái `isOn`, `power` (`0..1`), `effectiveRadius` (`45m`), `worldPosition` cho đàn cá ở Bước 3B.
- [x] **Chiếu sáng đèn đánh cá lên Shader mặt biển (`OceanSystem.ts`)**:
  - Thêm uniforms `uBoatLightPos`, `uBoatLightIntensity`, `uBoatLightRadius` (`58m`).
  - Tính **Subsurface Underwater Glow** (quầng sáng xanh ngọc–vàng xuyên nước biến điệu theo sóng) và **Specular trực tiếp từ giàn đèn** lấp lánh trên gợn sóng quanh tàu bán kính 30–50m, tự hòa hợp cường độ ngày/đêm.
- [x] **Kiểm tra build & dọn tài nguyên**: `dispose()` đầy đủ cho toàn bộ light, sprite, texture; `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 2 — Bước 3B: Tối ưu FPS & Ánh sáng đêm + Đàn cá AI tụ đèn & Máy dò Sonar 2D
- [x] **Tối ưu FPS về 55–60 FPS & Tinh chỉnh ánh sáng đêm (`GameEngine.ts`, `SkySystem.ts`, `OceanSystem.ts`, `FishingLightSystem.ts`, `DebugHUD.tsx`)**:
  - Thêm chế độ đồ họa **Mượt (`1.0×` pixelRatio — mặc định)** / **Cao (`1.5×`)** ngay trong `DebugHUD`.
  - Hạ shadow map `DirectionalLight` về `1024×1024` và tự động tắt shadow pass hoàn toàn vào ban đêm.
  - Rút gọn FBM bọt sóng từ 5 octave xuống 3 octave + warp nhẹ giúp giảm gần một nửa chi phí fragment shader mặt biển.
  - Dịu quầng khuếch tán đèn dưới nước xuống ~60% giữ tương phản rãnh sóng tối/sáng sâu hơn + tăng điểm lấp lánh specular đỉnh sóng; thu gọn 8 sprite halo đèn cao áp còn ~55% với tâm sáng sắc nét để nhìn rõ từng bóng đèn.
- [x] **Hệ thống Đàn cá AI tụ đèn (`client/src/engine/entities/FishSystem.ts` — đúng 2 draw calls)**:
  - Duy trì 9 đàn cá miền Trung (**Cá cơm**, **Cá nục**, **Cá trích**, **Cá ngừ con**) quanh bán kính `60m–450m`, tự động tái sinh phía trước mũi tàu khi vượt quá `600m`.
  - AI thực tế: hoảng sợ dạt xa & lặn sâu khi tàu chạy nhanh (`> 4.5 knots` hoặc `HẾT GA`) trong `< 45m`; ban đêm khi bật đèn (`power > 0.5`) và chạy chậm/dừng máy (`< 3.0 knots`), cá trong `< 85m` tụ về vòng sáng quanh tàu, nổi từ `-6m` lên `-0.8m` và bơi vòng tròn chặt (`attractionLevel` `0 -> 1.0`).
  - Hiển thị 3D bằng **1 `InstancedMesh`** (tối đa 320 con cá ánh bạc quẫy đuôi bơi theo bầy) + **1 `Points`** (135 gợn "cá nổi tăm" trên mặt sóng), kèm sẵn API `getSchools()`, `getNearestSchoolInfo()`, `getFishInPolygon()` cho Bước 3C và `dispose()` đầy đủ.
- [x] **Máy dò cá Sonar 2D (`client/src/ui/SonarHUD.tsx`, `MaritimeHUD.tsx`)**:
  - Đặt góc trên phải (`176×176px`), ẩn/hiện bằng phím **`R`** hoặc nút bấm, vẽ `<canvas>` 2D ~18Hz chế độ **Heading-Up**: 3 vòng `50m / 100m / 200m`, tia quét xoay mượt, phao tiêu đỏ/xanh, vòng nét đứt vùng đèn cá, đám mây tín hiệu cá đổi màu theo mật độ & độ nông sâu (xanh lục → vàng → đỏ cam nhấp nháy).
  - Thanh trạng thái hiển thị loài cá gần nhất + khoảng cách/độ sâu, tiến trình `"Đang gom đèn: XX%"` hoặc cảnh báo `"Giảm ga để không làm cá hoảng!"`; thêm `R Sonar` vào bảng gợi ý phím.
- [x] **Kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 2 — Bước 3C: Thả lưới vây, Khép vòng, Kéo tời thu cá (**HOÀN THÀNH GIAI ĐOẠN 2**)
- [x] **Tinh chỉnh hiển thị đàn cá tụ đèn & gợn tăm cá (`FishSystem.ts`)**:
  - Khi đàn cá tụ đèn (`attractionLevel > 0.5`) hoặc nổi nông, nâng một nhóm cá lên tầng sát mặt sóng (`waveHeight - 0.08` đến `+0.12`) kèm chuyển động nhảy/quẫy lưng ánh bạc nhô nhẹ khỏi mặt nước để nhìn thấy rõ bầy cá từ trên cao.
  - Đổi shader "tăm cá" thành các vòng gợn nước đồng tâm nở rộng và mờ dần liên tục (animated ripples/splashes).
  - Nâng cấp `getFishInPolygon()` dùng **20 điểm mẫu phân tầng** quanh mỗi đàn cá, phân biệt hiệu suất bắt theo độ nông/gom đèn (`80–95%` khi tụ đèn nổi nông vs `25–45%` khi còn ở sâu), trừ sản lượng khỏi đàn và tự tái sinh đàn mới khi cạn cá.
- [x] **Hệ thống Lưới Vây (`client/src/engine/systems/PurseSeineSystem.ts`, `BoatModel.ts` — đúng 3 Draw Calls)**:
  - Máy trạng thái `IDLE` → `DEPLOYING` → `CLOSING` → `HAULING` → `IDLE`, điều khiển bằng phím **`F`** (thả/khép lưới) và **`G`** (hủy thu hồi lưới khẩn cấp).
  - Thả phao neo đầu lưới cam/đỏ nhấp nháy tại `mounts.netStern`, nối đốt phao mỗi `3.5m` (tối đa `240m`), đống lưới cuộn trên boong đuôi tự thu nhỏ khi thả và đầy lại khi kéo tời.
  - 3 Draw Calls: **1 `InstancedMesh`** (phao đầu nhấp nháy + chuỗi phao vàng bám sóng), **1 `BufferGeometry`** dải lưới rủ sâu `2.6m` (`CanvasTexture` mắt lưới bán trong suốt) và **1 `Points`** bọt sủi trắng cá quẫy trong tâm vòng khi đang `CLOSING`/`HAULING`.
  - Tự động về Mo khi kéo tời (`~6 giây`), cộng sản lượng kg từng loài vào **Hầm cá (`2.000 kg`)** và phát sự kiện tổng kết mẻ lưới; `dispose()` đầy đủ.
- [x] **Tích hợp Radar lưới trên `SonarHUD.tsx` & Giao diện kéo lưới (`MaritimeHUD.tsx`, `GameEngine.ts`, `App.tsx`)**:
  - Vẽ trực tiếp đường vòng lưới màu cam/xanh lá và chấm chớp phao đầu ngay trên màn hình tròn `SonarHUD`.
  - Bổ sung thanh trạng thái lưới vây (chiều dài `Đã thả / 240m`, khoảng cách về phao đầu, gợi ý khép vòng, cảnh báo sắp hết lưới, tiến trình kéo tời), ô **Hầm cá (`kg / 2.000 kg`)** có chi tiết theo từng loài, thông báo **Toast tổng kết 5 giây** sau mỗi mẻ kéo và phím `F Lưới · G Hủy lưới` trên thanh gợi ý.
- [x] **Kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 2 — Bước 3C.5: Sửa logic vây lưới chuẩn nghề (Phao Đèn Giữ Cá & Hiển thị cá)
- [x] **Phao Đèn Giữ Cá (`PurseSeineSystem.ts`, `FishSystem.ts`, `SonarHUD.tsx`)**:
  - Khi bấm `[F]` thả lưới trong lúc đang bật đèn hoặc có đàn cá `< 55m`, tự động thả **Phao Đèn Giữ Cá** phát sáng xanh ngọc/trắng kèm quầng sáng trên mặt nước tại tâm đàn cá gần nhất (hoặc cách mạn 15m), giữ nguyên vị trí tối đa `50s` và tự thu hồi khi kéo xong hoặc hủy (`G`).
  - Mọi đàn cá trong bán kính `65m` quanh Phao Đèn bị "thôi miên" đứng yên cuộn tròn sát mặt nước quanh phao thay vì chạy theo tàu; hiển thị chấm sao sáng trắng/xanh lục lam trên `SonarHUD` để lái vẽ vòng vây chuẩn xác.
- [x] **Nới ngưỡng hoảng cá & Khung giờ đánh đèn (`FishSystem.ts`)**:
  - Nâng ngưỡng tốc độ hoảng cá khi chạy bình thường lên **`> 7.5 knots`** (`HẾT GA`, `< 35m`) — chạy `1/3` hoặc `2/3` (`4–6.5 knots`) không làm cá hoảng.
  - Khi đang thả lưới (`DEPLOYING`), cá đang tụ quanh Phao Đèn **không bị hoảng** khi tàu chạy vòng ngoài (`> 12m`, trừ khi đâm xuyên tâm ở `> 8 knots`).
  - Nới rộng khung giờ đèn có hiệu lực sang **`17:30 – 06:30`** với đường chuyển mượt ở hai rìa, đồng thời vẫn cho phép bắt được `38–55%` đàn cá ban ngày nếu vây trúng.
- [x] **Tăng độ rõ bầy cá & Dễ khép vòng hơn (`FishSystem.ts`, `PurseSeineSystem.ts`, `MaritimeHUD.tsx`)**:
  - Tăng kích thước cá trong `InstancedMesh` lên ~`1.4×`, lưng bạc sáng rõ hơn, nổi quẫy tại `waveHeight - 0.05` đến `+0.15`; khi đang `HAULING` có cá sẽ kéo trực tiếp đàn cá vào tâm vòng lưới nhảy quẫy tung bọt trắng cực kỳ sống động.
  - Nới bán kính khép vòng lên **`<= 24m`** (tối thiểu `45m` lưới), hiển thị `"Đã thả: XXm / 240m · Cách phao đầu: YYm"` và tô xanh lá nổi bật nút `[F] Khép vòng & Kéo lưới!` khi đủ điều kiện.
- [x] **Kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 3 — Bước 4A: Cảng cá Lạch Quèn ven bờ, Nước nông, Va chạm cứng & Cơ chế Cập cảng
- [x] **Không gian địa lý Cảng – Luồng phao – Ngư trường**:
  - Đặt cụm **Cảng cá Lạch Quèn** & mũi đất đá ven bờ phía Nam điểm xuất phát (cầu tàu chính `46m` nhô ra Bắc tại `x = 14, z = 98..144`, kè chắn sóng + Hải đăng tại `(-44.5, 99)`, Vùng neo đậu êm sóng tại `(1.5, 118)`).
  - Tàu xuất phát ở cửa cảng `(0, 0, 0)` hướng `-Z` ra luồng 5 phao tiêu; cập nhật `FishSystem.ts` giữ đàn cá luôn cách xa đất liền & cầu cảng (`PORT_EXCLUSION_ZONE`).
- [x] **Module Cảng cá 3D tối ưu (`client/src/engine/environment/PortSystem.ts` — ~6.500 tam giác, ~15 draw calls)**:
  - Đồi đảo đá phủ cỏ xanh + bờ kè bê tông rêu mốc + cầu tàu chính `46m` gắn 7 lốp chống va, cọc gỗ, thang xuống nước, bích neo.
  - Nhà lồng chợ cá mái tôn xanh + xưởng sửa tàu mái tôn đỏ cũ + biển hiệu `CanvasTexture` sắc nét **`"CẢNG CÁ LẠCH QUÈN"`**, sọt cá xanh & phuy dầu.
  - Trạm Hải đăng sọc đỏ-trắng có **đèn hải đăng xoay chớp ánh vàng ấm** nhìn rõ từ xa `700–900m` ban đêm; 4 cột đèn cầu cảng tự bật ban đêm (`hour < 6.0 || hour > 18.0`, tối đa 1 `PointLight` không đổ bóng).
  - Đăng ký đầy đủ 5 collider cứng (`solid` OBB/circle) vào `CollisionSystem.ts` để tàu trượt êm dọc cầu cảng, không xuyên bờ.
- [x] **Nước nông ven đảo & Vũng cảng êm sóng (`WaveMath.ts`, `OceanSystem.ts`)**:
  - Đồng bộ `getHarborCalmFactor(x, z)` CPU & GPU làm dịu biên độ sóng còn `0.28×` trong vũng neo đậu kín gió sau kè chắn sóng.
  - Kích hoạt tính độ sâu ven bờ trong Fragment Shader `OceanSystem.ts`: nước chuyển xanh ngọc sáng gần bờ kèm viền bọt trắng sóng vỗ nhẹ dọc vách đá/kè cảng.
- [x] **Cập cảng `[E]` & Chỉ dẫn về cảng (`GameEngine.ts`, `BoatController.ts`, `PortModal.tsx`, `MaritimeHUD.tsx`, `SonarHUD.tsx`)**:
  - Khung phao phát sáng xanh lá nổi trên mặt nước tại Vùng neo đậu khi tàu lại gần `< 120m`; tốc độ `< 2.5 knots` hiện gợi ý bấm **`[E]`** cập cảng, tự về Mo & khóa phím lái `WASD` khi mở **PortModal** (3 tab: `Chợ bán cá` xem hầm cá trực tiếp, `Tiếp tế & Sửa tàu`, `Xưởng nâng cấp` + nút `[E] Rời cảng ra khơi`).
  - Thêm biểu tượng **`⚓` + khoảng cách** trên La bàn `MaritimeHUD`, chấm vuông xanh lam / mũi tên chỉ hướng ở viền Radar `SonarHUD`, và `E Cập cảng` trên bảng phím gợi ý.
- [x] **Kiểm tra build & dọn tài nguyên**: `PortSystem.dispose()` đầy đủ; `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 3 — Bước 4A.5: Đại tu đồ họa Cảng cá Lạch Quèn chân thực & Sửa lỗi bố trí
- [x] **Sửa 4 lỗi hình học & hiệu ứng bị giả (`PortSystem.ts`)**:
  - Dời toàn bộ cột đèn sang mép Đông cầu tàu & hai bên ngoài rìa nhà chợ (`x = ±21.5`) — **tuyệt đối không che khuất biển `CẢNG CÁ LẠCH QUÈN`**, gắn thêm 2 đèn hắt cổ ngỗng + emissive nhẹ chiếu sáng mặt biển hiệu ban đêm.
  - Căn chỉnh lại gờ bê tông mép cầu tàu nằm khít hoàn toàn bên trong mặt sàn cầu (`x = 9.9..18.1`), xóa bỏ phần nhô lơ lửng.
  - Làm lại **tia sáng Hải đăng bằng Custom Gradient Shader (`LIGHTHOUSE_BEAM_*`)**: mờ mượt theo cả chiều dài tia lẫn góc Fresnel cạnh bên (`AdditiveBlending`, không còn hình nón cắt cạnh sắc như giấy).
  - Bỏ 3 thanh neon xanh gắt ở Vùng neo đậu; thay bằng **2 phao neo góc chớp xanh dịu + vạch sơn vàng đứt đoạn trên mép cầu tàu + dải đánh dấu mặt nước shader cực dịu (`alpha ~0.17–0.26`, hiện khi `< 90m`)**.
- [x] **Nâng cấp kiến trúc & chất liệu PBR phong hóa (`PortSystem.ts` — ~13.500 tam giác, ~23 draw calls)**:
  - Bộ texture PBR bê tông cũ (vết nứt, mảng ướt tối màu, rêu xanh sát chân kè, `roughnessMap` + `bumpMap`), tường vôi ố ẩm (`createWeatheredStuccoPBR`) và mái tôn sóng rỉ sét xanh/đỏ (`createCorrugatedRoofPBR`).
  - **Nhà lồng chợ cá mở thoáng**: hệ cột thép + vì kèo tam giác + 2 bàn cân bê tông + **4 đèn chụp công nghiệp treo dưới mái** kèm 1 `PointLight` vàng ấm chung rọi sáng không gian chợ ban đêm.
  - **Kho đá lạnh & Xưởng sửa tàu**: bổ sung cửa cuốn sắt gân ngang, cửa gỗ, khung cửa sổ phát ánh đèn vàng ban đêm, máng xối và biển hiệu atlas sắc nét `"KHO ĐÁ LẠNH"` / `"XƯỞNG SỬA TÀU"`.
  - **Đồi đá ven biển tự nhiên**: địa hình nhiều lớp gồ ghề + `28` mỏm đá tảng ven bờ (`InstancedMesh`) + `36` cây phi lao/bụi ven biển (`2 InstancedMesh`) + `18` chấm đèn nhà dân nhấp nháy trên sườn đồi ban đêm (`Points`).
- [x] **Đạo cụ đời thực & tàu NPC sống động (`PortSystem.ts`)**:
  - `InstancedMesh` sọt nhựa đựng cá nhiều màu (xanh dương, đỏ, vàng) xếp chồng trong chợ & trên cầu tàu; cụm thùng phuy dầu 200L có gân nổi đặt trên pallet gỗ; cuộn dây thừng neo cạnh bích sắt; cần cẩu bốc cá sơn vàng cũ trên cầu tàu; `2` tàu gỗ nhỏ & `2` thuyền thúng NPC neo dập dềnh ở mạn Đông cầu tàu (không cản lối vào bến cập mạn Tây).
- [x] **Làm mềm bọt sóng vỗ bờ (`OceanSystem.ts`)**:
  - Nhân độ sâu ven bờ với nhiễu FBM động 2 lớp theo `uTime` tạo mảng bọt sóng vỗ loang lổ, dập dềnh tự nhiên và tan mượt ra ngoài khơi, xóa đường viền trắng thẳng tắp.
- [x] **Giữ nguyên 5 collider cứng + vùng cập cảng `[E]` & kiểm tra build**: Chạy `npm run build` trong `client/` đạt 0 lỗi TypeScript và 0 lỗi GLSL.

## Giai đoạn 3 — Bước 4B: Chợ cá biến động giá & Tài nguyên sinh tồn (Dầu, Đá lạnh, Độ bền vỏ)
- [x] **Hệ thống Kinh tế & Sinh tồn (`client/src/engine/systems/EconomyResourceSystem.ts`)**:
  - **Tiền tệ & Giá chợ biến động:** Khởi tạo `3.000.000 đ`; bảng giá 4 loài cá (`Cá cơm 35k`, `Cá trích 42k`, `Cá nục 55k`, `Cá ngừ con 115k`) tự động biến động `0.80×–1.30×` lúc `06:00` sáng hoặc mỗi 4 phút thực tế kèm trạng thái `Giá cao ▲ / Ổn định — / Giá thấp ▼`.
  - **Dầu Diesel (`300 L`, `22.000 đ/L`):** Tiêu hao theo nấc tay ga (`MO 0.03 L/s` → `HẾT GA 0.45 L/s`) + máy phát điện giàn đèn đánh cá (`+0.18 L/s`). Khi cạn `0 L`: tự đưa ga về `MO`, tắt giàn đèn `L` và bật nút **"Gọi tàu cứu hộ kéo về cảng"** (`400.000 đ`, không soft-lock kể cả khi ít tiền, cấp tạm `40 L` dầu).
  - **Đá lạnh (`400 kg`, `2.500 đ/kg`) & Độ tươi cá (`0–100%`):** Đá tan `0.15 kg/s` và tăng thêm khi ướp cá trong hầm; cá mới bắt tính độ tươi trung bình trọng số, còn đá giữ `90–100%`, hết đá tụt `0.8%/s` (tối thiểu `25%`). Độ tươi nhân giá bán từ `105%` (`>= 95%`) xuống `45%` (`25%`).
  - **Độ bền thân tàu (`0–100%`, `25.000 đ/1%`):** Kết nối `CollisionSystem.solidImpactSpeed` (đâm cứng `> 2.2 m/s` trừ `2.5–16%`, cập cảng nhẹ `< 2.2 m/s` & đụng phao không mất máu) + hao mòn nhẹ khi chạy `HẾT GA` trong sóng bão `>= 1.7×`. Dưới `35%` giới hạn tốc độ `75%`; về `0%` tự cứu hộ kéo về cảng (thất thoát `40%` cá, vá tạm `25%` vỏ).
- [x] **Hoàn thiện Modal Cảng cá (`client/src/ui/PortOverlay.tsx`)**:
  - Thanh tổng quan đầu Modal (Tiền, Hầm cá, Dầu, Đá, Vỏ tàu).
  - **Tab 1 — Chợ bán cá:** Bảng giá hôm nay kèm mũi tên biến động, độ tươi & đơn giá thực nhận từng loài, nút **Bán lẻ từng loài** và nút **Bán toàn bộ hầm cá (+X đ)**.
  - **Tab 2 — Tiếp tế & Sửa tàu:** Tiếp dầu (`+50 L` / `Đổ đầy bình`), nạp đá (`+100 kg` / `Nạp đầy đá`), sửa chữa thân tàu về `100%`.
  - **Tab 3 — Xưởng nâng cấp:** Giữ nguyên khung chờ Bước 4C.
- [x] **HUD Sinh tồn & Debug (`MaritimeHUD.tsx`, `DebugHUD.tsx`, `GameEngine.ts`, `App.tsx`)**:
  - Bổ sung thanh glassmorphism **Vốn & Sinh tồn** (Tiền, Dầu, Đá lạnh, Thân tàu) ở góc dưới trái, nhãn **Tươi XX%** ngay trên ô Hầm cá, nút cứu hộ khẩn cấp, banner cảnh báo Toast (`z-40` hiện rõ cả khi đang mở Modal) và nút **`+5tr đ (Test)`** trong `DebugHUD`.
  - Không thêm mesh 3D mới — giữ nguyên hiệu năng 45–60 FPS; `npm run build` đạt 0 lỗi TypeScript.

## Giai đoạn 3 — Bước 4B.5: Cứu hộ Hàng hải Chân thực (Bộ đàm VHF Kênh 16, Tàu SAR-37 & Dây cáp 3D)
- [x] **Module Tàu cứu hộ & Lai dắt 3D (`client/src/engine/systems/RescueSystem.ts` — < 2.800 tam giác, 7 draw calls)**:
  - Dựng mô hình **Tàu cứu hộ `SAR-37`** dài ~13m (thân cam cứu hộ, cabin trắng, sọc chéo trắng-xanh + chữ `SAR-37` bằng `CanvasTexture` không lật ngược 2 mạn, 8 lốp chống va, cột radar, đèn pha mũi và **đèn xoay cảnh báo cam** có halo sprite nhìn rõ từ xa ban đêm).
  - Tàu `SAR-37` tính nhấp nhô & nghiêng trực tiếp theo sóng Gerstner (`getWaveHeightAndNormal`).
  - **Dây cáp lai dắt 3D động (Catenary Tow Rope):** Ống trụ 12 đốt cập nhật in-place (1 draw call, 0-frame lag sau `BuoyancySystem`), võng parabol tự nhiên khi mới móc và căng thẳng lên khi kéo.
  - **2 dịch vụ cứu hộ đầy đủ (thay hoàn toàn teleport tức thời):**
    - **Chế độ A — Tiếp dầu trên biển (`REFUEL_AT_SEA`):** SAR-37 spawn ngoài khơi (~108m, kiểm tra né đất liền/cầu cảng), chạy áp mạn (~10m), bơm `80 L` dầu trong `4s` (`600.000 đ`, nếu thiếu tiền trừ tối đa số dư và vẫn bơm hỗ trợ `50 L`), rồi quay đầu rời đi.
    - **Chế độ B — Lai dắt về Cảng cá Lạch Quèn (`TOW_TO_PORT`):** SAR-37 chạy lên trước mũi (~18m), móc cáp 3D và kéo thật trên sóng (~7.7 knots) theo chuỗi waypoint an toàn né cầu cảng/đê chắn sóng vào đúng Vùng neo đậu; tự xoay mũi tàu người chơi theo cáp kéo và giữ nguyên vật lý nổi 8 điểm. Mở nút **`[⏩ Tua nhanh vào bến]`** sau `6s` kéo, thả cáp & rời bến khi cập bến, cấp `40 L` dầu / vá tạm `25%` vỏ (nếu vỡ vỏ 0%) và trừ phí `400.000 đ` tối đa theo số dư.
  - Tách sẵn API `attachTowTarget(target)` / `detachTow()` sạch sẽ cho Giai đoạn 5 (Multiplayer kéo cứu hộ lẫn nhau).
- [x] **Giao diện Bộ đàm VHF Kênh 16 & Công cụ test (`MaritimeHUD.tsx`, `DebugHUD.tsx`, `GameEngine.ts`, `App.tsx`)**:
  - Tự động mở bảng **Bộ đàm VHF Kênh 16** khi cạn dầu (hoặc mở bất cứ lúc nào qua nút `📻 VHF 16`) với 2 lựa chọn rõ ràng kèm giá.
  - Thanh trạng thái Radio trực tiếp (`Đang tiếp cận...` → `Đang bơm dầu...` / `Đang móc cáp...` → `Đang lai dắt (còn Xm)` + nút `[⏩ Tua nhanh vào bến]`).
  - Thêm nút test nhanh **`Xả cạn dầu`** trong `DebugHUD.tsx` để kiểm thử tức thời cả 2 chế độ cứu hộ.
- [x] **Kiểm tra build & dọn tài nguyên**: `RescueSystem.dispose()` đầy đủ; `npm run build` đạt 0 lỗi TypeScript.

## Giai đoạn 3 — Bước 4C: Xưởng Nâng Cấp Tàu (5 hạng mục × 4 cấp) & Lưu/Tải Tiến Độ DTO (CHỐT GIAI ĐOẠN 3)
- [x] **Hệ thống Nâng cấp Tàu (`client/src/engine/systems/UpgradeSystem.ts`)**:
  - 5 hạng mục × 4 cấp (Cấp 1 mặc định → Cấp 4 tối đa), giá tăng dần hợp lý theo vòng lặp đánh bắt (`4.0M – 35.0M đ`):
    1. **Động cơ Diesel (`engine`):** Tốc độ tối đa `6.0 → 9.0 m/s` (~11.7 → 17.5 knots), tăng gia tốc & độ nhạy bánh lái, giảm tiêu hao dầu (`100% → 82%`) và tăng độ đậm vệt bọt đuôi ở Cấp 3–4 (`WakeSystem.ts`).
    2. **Giàn đèn Cao áp (`lights`):** Bán kính chiếu mặt biển `55m → 105m`, tầm hút cá `85m → 180m`, tốc độ gom tụ lên đến `+80%`, cường độ đèn mạnh hơn & sắc ánh sáng xanh-trắng cao áp ở Cấp 3–4 (`FishingLightSystem.ts`, `FishSystem.ts`, `OceanSystem.ts`).
    3. **Lưới Vây & Tời Kéo (`net`):** Chiều dài lưới tối đa `240m → 480m` (pre-allocated buffer, 0 phân bổ lại GPU), rút ngắn kéo tời `5.5s → 2.8s`, cộng tỷ lệ giữ cá `+5%` mỗi cấp (`PurseSeineSystem.ts`, `FishSystem.ts`).
    4. **Hầm Cá & Cách Nhiệt (`hold`):** Hầm cá `2.000 → 8.000 kg`, khoang đá `400 → 1.300 kg`, giảm tốc độ tan đá `-15%` mỗi cấp (`PurseSeineSystem.ts`, `EconomyResourceSystem.ts`).
    5. **Radar Sonar & Bình Dầu (`sonarFuel`):** Mở rộng tầm quét `SonarHUD` `200m → 400m` (vòng cự ly tự động cập nhật theo tầm quét), bình dầu `300 → 900 L` và bật **thanh radar xoay 3D trên nóc cabin** từ Cấp 2 (`BoatModel.ts`).
- [x] **Hoàn thiện Tab 3 "Xưởng nâng cấp" (`client/src/ui/PortOverlay.tsx`)**:
  - 5 thẻ nâng cấp kính mờ có thanh đốt 4 vạch (`Cấp X / 4`), so sánh thông số `Hiện tại → Cấp tiếp theo`, nút `Nâng cấp (X đ)` / nhãn `✓ ĐÃ TỐI ĐA`, cùng dải thống kê hành trình (`Mẻ lưới · Tổng kg · Doanh thu`) ở đầu Modal.
- [x] **Hệ thống Lưu/Tải Tiến Độ chuẩn DTO (`client/src/engine/systems/SaveSystem.ts`)**:
  - Schema `PlayerSaveData` (`schemaVersion: 1`, `savedAt`, `money`, `fuel`, `ice`, `hullIntegrity`, `upgrades`, `cargo`, `market`, `world`, `stats`) lưu tại `localStorage` (`ngudan_lachquen_save_v1`), kiểm tra an toàn tọa độ chống kẹt collider khi tải lại (`F5`) và luôn khôi phục ở trạng thái `IDLE` / ga `MO`.
  - **Auto-save** khi bán cá, tiếp tế/sửa tàu, nâng cấp, cập/rời cảng, kéo mẻ lưới, hoàn tất cứu hộ và định kỳ mỗi 30 giây, kèm huy hiệu mờ **`Đã lưu ✓`** 2 giây trên `MaritimeHUD`.
  - Bổ sung nút **`💾 Lưu ngay`** và nút **`Chơi lại từ đầu`** (xác nhận bấm 2 lần an toàn) trong cả `PortOverlay` lẫn `DebugHUD`.
- [x] **Kiểm tra build & tài liệu**: `npm run build` đạt 0 lỗi TypeScript; cập nhật `GAME_SPEC.md` (chốt Giai đoạn 3 & ghi chú DTO `PlayerSaveData` cho GĐ5).

## Giai đoạn 4 — Bước 5A: Thời tiết Động, Mưa 3D (1 Draw Call), Giông Bão & Tách Menu Cài Đặt / Khóa Debug Production
- [x] **Tách Menu Cài đặt người chơi (`client/src/ui/SettingsModal.tsx`) & Khóa `DebugHUD` bản thật (`App.tsx`)**:
  - Bọc `DebugHUD` nghiêm ngặt trong `import.meta.env.DEV` để hoàn toàn loại bỏ bảng cheat/dev khỏi bản build production (`npm run build`).
  - Thêm nút **`⚙️ Cài đặt [Esc]`** + chỉ số FPS 1 dòng gọn gàng ở góc trên trái (khi người chơi bật công tắc `Hiển thị FPS`); bên trong Modal có chuyển đồ họa `Mượt (1.0×) / Cao (1.5×)`, công tắc `Hiển thị FPS` & `Hiển thị gợi ý phím`, mục chờ `🔊 Âm lượng (Mở ở Bước 5B)`, nút `💾 Lưu tiến độ ngay` (kèm giờ lưu gần nhất) và `Chơi lại từ đầu` (xác nhận 2 bước).
- [x] **Hệ thống Thời tiết Động (`client/src/engine/environment/WeatherSystem.ts`)**:
  - **4 trạng thái nội suy mượt (~17s):** `CALM` (`Biển êm 0.55×`), `BREEZY` (`Gió vừa 1.0×`), `RAIN` (`Mưa rào 1.35×`), `STORM` (`Giông bão 1.80×`).
  - **Chu kỳ 3–5 phút & Dự báo bão trước 45 giây:** Tự động phát cảnh báo Đài khí tượng đếm ngược 45s trên `MaritimeHUD` trước khi bão đổ bộ; cơ chế **Risk–Reward** (mưa/bão làm tăng xác suất xuất hiện `Cá ngừ con` và át tiếng máy giúp cá đỡ hoảng hơn, nhưng chạy `HẾT GA` hao vỏ nhanh hơn và gió đẩy tàu trôi ngang ngoài khơi trong khi vũng cảng Lạch Quèn vẫn êm sóng chắn gió).
  - **Mưa 3D 1 Draw Call (`THREE.LineSegments`):** `620` vệt mưa nghiêng theo gió trong khối `40m × 22m × 40m` lặp vòng bám camera; tự ẩn hoàn toàn (`visible = false`, 0 chi phí CPU/GPU) khi trời tạnh.
  - **Chớp sét & Khí quyển (`SkySystem.ts`):** Nhấp nháy chớp sét đôi trực tiếp lên `HemisphereLight` & màu sương mù `FogExp2` (0 nguồn sáng mới, 0 rebake PMREM mỗi frame).
  - Lưu trạng thái thời tiết vào `SaveSystem.ts` (`world.weather`).
- [x] **Cập nhật HUD, Dev Tools & Vùng cấm cá quanh cảng (`MaritimeHUD.tsx`, `DebugHUD.tsx`, `FishSystem.ts`)**:
  - Thêm nhãn thời tiết hiện tại (`☀️ / ⛅ / 🌧️ / ⛈️`) cạnh đồng hồ trên `MaritimeHUD` + banner đếm ngược dự báo bão; thêm 4 nút chọn nhanh **`Êm / Gió vừa / Mưa / Bão`** trong `DebugHUD` (Dev-only).
  - Tăng bán kính cấm đàn cá quanh cầu tàu `Cảng cá Lạch Quèn` lên **`115m`** (kèm lực đẩy nhẹ cá ra khơi) để đàn cá không bao giờ tụ sát cầu tàu.
- [x] **Kiểm tra build & dọn tài nguyên**: `WeatherSystem.dispose()` đầy đủ; `npm run build` đạt 0 lỗi TypeScript và xác nhận `DebugHUD` bị loại sạch khỏi bundle production.

## Giai đoạn 4 — Bước 5B: Hệ thống Âm thanh Hàng hải Web Audio API & Cài đặt Âm lượng
- [x] **Module Âm thanh Tổng hợp Chân thực (`client/src/engine/systems/AudioSystem.ts`)**:
  - **Autoplay-safe & Tab-visibility:** Tự khởi tạo/resume `AudioContext` ở lần tương tác đầu tiên (`pointerdown`/`keydown`), tạm dừng êm khi đổi tab (`visibilitychange`), giải phóng sạch khi `dispose()`.
  - **Cây trộn âm chuẩn phòng thu:** `EngineGain`, `AmbientGain`, `SfxGain` → `MasterGain` → `DynamicsCompressorNode` (chống méo/clip) + `ConvolverNode` hồi âm mặt biển mở siêu nhẹ cho Còi, Sấm và Sonar; 3 buffer nhiễu nâu/hồng/trắng 4 giây crossfade không vết nối (0 cấp phát node mỗi frame).
  - **4 lớp âm nền liên tục ấm, sâu, không chói tai:**
    1. **Máy nổ Diesel tàu gỗ:** Nhịp nổ "phình phịch" đặc trưng (oscillator trầm `31–65 Hz` điều biên LFO `6.6–17.4 Hz` + cộng hưởng thân gỗ `92 Hz` + tiếng xả pô trầm + tiếng rẽ nước dọc mạn tàu theo tốc độ), tắt êm khi cạn dầu hoặc mở Modal cảng.
    2. **Sóng biển & Gió khơi:** Sóng thở theo chu kỳ LFO `~7.2s` + gió rít dây cáp tăng theo `waveIntensity` & thời tiết, và dịu hẳn khi chạy vào vũng êm sau kè Cảng cá Lạch Quèn (`getHarborCalmFactor`).
    3. **Mưa nhiệt đới 2 lớp:** Tiếng mưa phủ mặt biển + tiếng hạt mưa rơi trên mái cabin theo `rainDensity` (`WeatherSystem`).
    4. **Tời kéo lưới thủy lực & Cá quẫy bọt:** Tiếng tời cơ khí trầm kết hợp nước sủi bọt khi `CLOSING`/`HAULING`.
  - **8 hiệu ứng sự kiện chân thực (SFX):** Còi hơi tàu cá 2 tông trầm (`127.5 Hz + 160.8 Hz`, giữ phím **`H`** hoặc nút HUD có vang mặt biển), tiếng sấm rền trễ `0.45–1.6s` sau tia chớp `STORM`, tiếng "cộp" gỗ va cầu cảng vs tiếng va phao tiêu nhẹ (cooldown `0.36s`), tiếng cầu dao *tách* + chấn lưu đèn cao áp `L`, tiếng *tõm* thả phao / khép lưới / chuông báo thu cá, tiếng rè bộ đàm VHF `SAR-37`, âm giao dịch chợ cá/tiếp tế/sửa tàu/nâng cấp, và tiếng ping Sonar siêu êm khi có đàn cá `< 90m` (nghỉ tối thiểu `2.8s`).
- [x] **Giao diện Âm lượng & Phím tắt (`SettingsModal.tsx`, `MaritimeHUD.tsx`, `App.tsx`, `BoatController.ts`)**:
  - Mở khóa đầy đủ mục **🔊 Âm lượng hàng hải** trong `SettingsModal.tsx` (Mute + 3 thanh trượt: Âm lượng tổng, Máy tàu & Biển, Hiệu ứng) và lưu bền vững tại `localStorage` (`ngudan_lachquen_audio_v1`).
  - Thêm nút loa nhanh **`🔊 / 🔇 [M]`** cạnh nút `⚙️ Cài đặt`, nút giữ **`📢 Còi [H]`** trên `MaritimeHUD`, và cập nhật `H Còi tàu · M Âm thanh` vào bảng gợi ý phím.
- [x] **Kiểm tra build**: `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 4 — Bước 5C: Vá cân bằng âm thanh Mưa/Sấm bão & Điều khiển Cảm ứng Mobile + Responsive UI (CHỐT GIAI ĐOẠN 4)
- [x] **Vá cân bằng âm thanh Mưa & Sấm 2 lớp (`AudioSystem.ts`, `WeatherSystem.ts`)**:
  - Giảm âm lượng tiếng mưa xuống ~38% và hạ bộ lọc xuống `LowPass 1350 Hz` (dùng nhiễu hồng ấm, bỏ hoàn toàn tiếng xì trắng chói tai) để mưa êm dịu ở nền sau.
  - Nâng cấp tiếng **Sấm 2 lớp** nghe uy lực trên cả loa laptop nhỏ lẫn tai nghe: **Lớp 1 (Thunder Crack)** nổ đanh `250–950 Hz` (`0.28–0.44s`) + **Lớp 2 (Rolling Rumble)** rền trầm quét `360 Hz → 90 Hz` (`2.7–4.0s`) có 2 nhịp dội vang qua `ConvolverNode` & `DynamicsCompressorNode` chống méo loa.
  - Rút ngắn nhịp chớp sét đầu tiên khi vào `STORM` (`<= 2.2s`) và đảm bảo 100% mỗi tia chớp kích hoạt `onLightningStrike -> triggerLightningThunder()`.
- [x] **Đầu vào cảm ứng & Camera đa chạm trên Canvas (`BoatController.ts`, `GameEngine.ts`)**:
  - Thêm `setTouchRudder(-1 | 0 | 1)` và `setThrottleLevel(0..4)` không xung đột bàn phím `WASD`, tự reset khi khóa điều khiển hoặc mất focus.
  - Đặt `touch-action: none` trên canvas WebGL; hỗ trợ **kéo 1 ngón xoay camera** và **chụm/tách 2 ngón (Pinch-to-Zoom 12m–45m)** mượt mà, không lọt thao tác nút HUD xuống canvas.
  - Tự động giảm số hạt mưa xuống `350` hạt trên thiết bị di động (`isMobile`) để giữ FPS ổn định.
- [x] **Bộ Điều Khiển Cảm Ứng (`client/src/ui/TouchControls.tsx`) & Responsive Mobile UI (`MaritimeHUD.tsx`, `SonarHUD.tsx`, `PortOverlay.tsx`, `SettingsModal.tsx`, `App.tsx`, `index.html`)**:
  - Tự nhận diện thiết bị cảm ứng (`pointer: coarse` hoặc `maxTouchPoints > 0 && width <= 1024`) kèm tùy chọn **`Điều khiển cảm ứng: Tự động / Luôn bật / Tắt`** trong `SettingsModal.tsx` để test trực tiếp trên PC.
  - **Bố cục ngón cái tối ưu:** Cột **Tay ga Telegraph 5 nấc dọc** trượt/chạm bên trái (`HẾT GA` → `LÙI`), 2 nút lớn **Bẻ lái TRÁI (`◀`) / PHẢI (`▶`)** bên dưới phải (có pointer capture không kẹt nút), vòng cung nút **`💡 Đèn`**, **`🕸️ Lưới / Khép!`** (+ `✕ Hủy`), **`📢 Còi`** và **`⚓ Cập cảng`** nổi bật.
  - Responsive hoàn chỉnh: tự ẩn gợi ý phím & đồng hồ desktop khi bật TouchControls; thu gọn `SonarHUD` xuống `120×120px` trên màn hình nhỏ (`<= 900px`); `PortOverlay` & `SettingsModal` cuộn dọc mượt không cắt nút; banner gợi ý xoay ngang có nút đóng (không chặn chơi) ở màn hình dọc hẹp (`< 600px`); cập nhật viewport chuẩn mobile & tiêu đề **`Ngư Dân Lạch Quèn 3D`** trong `client/index.html`.
- [x] **Kiểm tra build & tài liệu**: `npm run build` trong `client/` đạt 0 lỗi TypeScript; cập nhật `GAME_SPEC.md` chốt trọn Giai đoạn 4.

## Giai đoạn 4 — Bước 5C.5: Sấm Sét 3D Đáng Sợ, Tự Động Xoay Ngang 2 Tầng trên Mobile & Khử Đè HUD
- [x] **Sấm Sét 3D & Tiếng Sấm 3 Tầng uy lực (`WeatherSystem.ts`, `AudioSystem.ts`, `GameEngine.ts`)**:
  - **Tia sét gấp khúc 3D có nhánh (`THREE.LineSegments`, 1 draw call):** Tự sinh tia sét trắng-xanh rạch từ tầng mây (~`124m`) đâm thẳng xuống mặt biển phía trước tầm nhìn camera (`90m–260m`) với 4 nhánh phụ chẻ ra, nhấp nháy kép đồng bộ chớp bầu trời.
  - **Phân loại khoảng cách sét đánh:** `60%` **Sét gần** (trễ chỉ `0.08–0.30s`, cường độ `0.86–1.0`, kèm **rung camera 0.45s** đúng thời điểm sấm nổ tới tai) và `40%` **Sét tầm trung** (trễ `0.35–0.65s`).
  - **Tiếng Sấm 3 tầng qua `WaveShaperNode` bão hòa ấm & Ducking nền:**
    1. *Xé trời (`0–0.25s`, `900–3200 Hz`):* 2–3 cú nổ đanh tách nhịp *ĐOÀNG-CRẮC!* nghe sắc lạnh trên cả loa điện thoại/laptop.
    2. *Sóng xung kích (`0.04–0.85s`, `112 Hz → 34 Hz`):* Cú đấm sub-bass nặng ngực.
    3. *Sấm rền nhiều nhịp (`0.15–4.4s`, `420 Hz → 75 Hz`):* 3 đợt dội vang mặt biển kết hợp tự giảm âm mưa/gió còn `64%` trong `1.25s` để sấm vang tách bạch.
- [x] **Tự Động Xoay Ngang 2 Tầng không chặn chơi (`client/public/manifest.json`, `index.html`, `App.tsx`, `GameEngine.ts`, `TouchControls.tsx`)**:
  - **Tầng 0 (PWA Manifest):** `manifest.json` (`"display": "fullscreen"`, `"orientation": "landscape"`) gắn vào `index.html`.
  - **Tầng 1 (Mobile Frosted Welcome Splash):** Màn hình chào trong suốt hiện tàu/biển sống phía sau với nút **`[⚓ RA KHƠI NGAY]`** kích hoạt ngay `AudioContext`, gọi `requestFullscreen()` & `screen.orientation.lock('landscape')` cho Android Chrome/Edge, kèm nút **`⛶`** bật/tắt Fullscreen trên góc trái.
  - **Tầng 2 (CSS Auto-Landscape Fallback cho iOS Safari & DevTools dọc):** Khi máy cảm ứng vẫn ở khổ dọc (`height > width`), tự xoay `#game-viewport` `90°` (`width: 100dvh; height: 100dvw; rotate(90deg)`), tự resize Three.js đúng tỉ lệ logic (`container.clientWidth/Height`) và biến đổi ngược tọa độ vuốt camera (`logicalDx = rawDy, logicalDy = -rawDx`) lẫn thanh trượt Tay ga 5 nấc khớp 100% với mắt nhìn.
- [x] **Sửa triệt để lỗi đè HUD Mobile ngang (`MaritimeHUD.tsx`, `TouchControls.tsx`, `SonarHUD.tsx`, `DebugHUD.tsx`)**:
  - Hàng trên phân tách sạch (`⚙️ / 🔊 / ⛶ / FPS` · La bàn 1 dòng mảnh · `Sonar 110×110px`); `DebugHUD` tự thu gọn thành chip `🛠️ Dev` siêu nhỏ trên màn hình gọn.
  - Cột Tay ga dọc sát mép trái giữa, thẻ Sinh tồn góc dưới trái (`<= 44%` chiều ngang) tách biệt hoàn toàn cụm lái `◀ TRÁI / PHẢI ▶` và vòng nút hành động góc dưới phải — không đè hay cắt chữ trên màn hình `667×375px` trở lên.
- [x] **Kiểm tra build**: `npm run build` trong `client/` đạt 0 lỗi TypeScript.

## Giai đoạn 4 — Bước 5C.6: Đại tu Tiếng Sấm Bão Hybrid/Reverb 3.5s, Sét 3 Nhịp & Safe-Area cho iPhone thật
- [x] **Đại tu hoàn toàn Tiếng Sấm Sét (`client/src/engine/systems/AudioSystem.ts`)**:
  - **Cơ chế Hybrid cắm file sấm thật:** Tự động thử tải êm ái `/audio/thunder_1.mp3`, `thunder_2.mp3`, `thunder_3.mp3` (kiểm tra `content-type` tránh lỗi HTML fallback, không báo lỗi đỏ khi chưa có file); nếu có file thật sẽ random phát kèm biến thiên `playbackRate` (`0.88–1.12`) và âm lượng theo cường độ sét.
  - **Bộ tổng hợp Sấm Bão Biển 4.5–6.0s dự phòng có `ConvolverNode` Reverb 3.5 giây:** Xóa bỏ hoàn toàn các xung 30–60ms chói gây tiếng "cách/tách"; thay bằng 3 lớp dày uy lực qua `WaveShaperNode` + `DynamicsCompressorNode`:
    1. *Initial Thunder Boom (`0.0–0.98s`, `160–650 Hz`):* Attack 16ms + giữ lực sustain dày `0.25s` tạo tiếng **"ĐOÀNG / ẦM!"** nghe cực rõ trên cả loa iPhone lẫn laptop.
    2. *Crackling Sky Rip (`0.04–1.45s`):* 5–7 đợt noise nối liền lọc `400–1400 Hz` đi qua reverb 3.5s mô phỏng xé không khí kéo dài.
    3. *Heavy Rolling Echoes (`0.35–5.6s`):* 3 đợt sóng noise trầm lệch pha (`0.35s / 1.2s / 2.3s`) quét `LowPass 320 Hz → 85 Hz` trồi sụt dội vang bầu trời, kèm tự giảm nền mưa/gió còn `60%` trong `1.35s`.
- [x] **Tăng kịch tính Sét đánh & Nút Test nhanh (`WeatherSystem.ts`, `SkySystem.ts`, `GameEngine.ts`, `DebugHUD.tsx`)**:
  - Sét gần (`intensity >= 0.85`) lóe **3 nhịp liên tiếp trong `0.38s`**, tăng chớp sáng bầu trời & phản chiếu mặt biển (`hemiLight +3.8`, `primaryLight +1.45`) làm nổi bật bóng đen thân tàu; nhân 3 sợi lõi tia sét 3D trong cùng 1 draw call để nhìn rõ nét trên màn hình điện thoại.
  - Thêm nút **`⚡ Gọi sét (Test)`** trong `DebugHUD` (Dev-only) để kích hoạt sét đánh gần & nghe kiểm tra tiếng sấm ngay lập tức.
- [x] **Vùng đệm an toàn `env(safe-area-inset-*)` cho iPhone thật (`index.css`, `App.tsx`, `MaritimeHUD.tsx`, `TouchControls.tsx`, `SonarHUD.tsx`)**:
  - Ánh xạ biến `--safe-top / --safe-right / --safe-bottom / --safe-left` động theo cả hướng xoay ngang tự nhiên lẫn trạng thái xoay CSS `90°` (`css-rotated-landscape`) để mọi nút Tay ga, Sinh tồn, Lái và Sonar luôn né gọn Dynamic Island / tai thỏ và thanh Home Bar trên iPhone thật.
- [x] **Kiểm tra build**: `npm run build` trong `client/` đạt 0 lỗi TypeScript.

---

## Giai đoạn 5 — Bước 6A: Hạ tầng Docker PostgreSQL + Redis, Backend Java 21 Quarkus, Đăng nhập & Đồng bộ Lưu Game Cloud
- [x] **Hạ tầng Docker Desktop (`docker-compose.yml` & `.env.example`)**:
  - `postgres:16-alpine` (`ngudan_db`, user `ngudan`, cổng ngoài **`5435:5432`**, volume `pg_data`, `pg_isready` healthcheck).
  - `redis:7-alpine` (cổng ngoài **`6380:6379`**, AOF persistence, volume `redis_data`, `redis-cli ping` healthcheck).
- [x] **Backend Java 21 + Quarkus 3.21.4 (`server/`)**:
  - Cấu hình `pom.xml` (`quarkus-rest-jackson`, `quarkus-hibernate-orm-panache`, `quarkus-jdbc-postgresql`, `quarkus-redis-client`, `quarkus-elytron-security-common`) và `application.properties` (`0.0.0.0:8080`, CORS mở cho `localhost:5173` & điện thoại mạng LAN, ưu tiên biến môi trường cho bước deploy Cloud).
  - Thiết kế 2 bảng PostgreSQL (`PlayerEntity` -> `players`, `PlayerSaveEntity` -> `player_saves` có FK unique `player_id` + cột `money` & `total_fish_caught_kg` đánh chỉ mục sẵn cho BXH Bước 6C).
  - Quản lý phiên đăng nhập trên **Redis** (`SessionService.java`: token 32-byte ngẫu nhiên `session:<token> -> playerId`, TTL 7 ngày `604800s`), băm mật khẩu bằng **Bcrypt** (`BcryptUtil`) và kiểm tra tính hợp lệ dữ liệu lưu (`SaveValidationService.java`: `schemaVersion == 1`, `money >= 0`, `fuel/ice >= 0`, `hullIntegrity 0..100`, 5 `upgrades` trong `1..4`).
  - Hoàn thiện 6 REST API: `GET /api/health` (kiểm tra PostgreSQL + Redis), `POST /api/auth/register` (tự sinh biển số `NA-xxxxx-TS` nếu để trống), `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/player/save`, `PUT /api/player/save`.
- [x] **Tích hợp Frontend Auth, Cloud Save & Biển số tàu 3D động (`client/`)**:
  - Tạo `client/src/network/ApiClient.ts` (tự nhận diện `VITE_API_URL` hoặc `http://${window.location.hostname}:8080` cho LAN mobile, tự khôi phục phiên đăng nhập khi F5).
  - Tạo `client/src/ui/AuthModal.tsx` (hiển thị trạng thái máy chủ trực tiếp `🟢 Máy chủ trực tuyến` / `⚪ Chế độ Offline`, Đăng nhập / Đăng ký kèm biển số tàu và nút **`Chơi Offline`** hoạt động hoàn toàn độc lập không cần Backend).
  - Nâng cấp `BoatModel.ts` (`setRegistrationNumber(boatCode)`) vẽ lại số hiệu tàu sắc nét trên cả hai mạn vỏ tàu tức thời mà không cấp phát thêm texture GPU; nâng cấp `GameEngine.ts`, `SaveSystem.ts`, `App.tsx`, `MaritimeHUD.tsx` và `SettingsModal.tsx` đồng bộ Cloud Save có **throttle tối thiểu 5 giây**, huy hiệu **`☁️ Đã lưu Cloud`** và thẻ quản lý tài khoản / nút **`Đăng xuất`**.
- [x] **Kiểm tra biên dịch cả 2 đầu**: `npm run build` trong `client/` đạt 0 lỗi TypeScript; `mvn compile` & `mvn package -DskipTests` trong `server/` (Java 21 Quarkus) thành công 0 lỗi.

## Giai đoạn 5 — Bước 6A.5: Tách biệt tuyệt đối Save Offline & Save Cloud (Khởi tạo tài khoản mới từ Server)
- [x] **Khởi tạo dữ liệu mặc định từ phía Backend (`SaveValidationService.java`, `AuthResource.java`, `PlayerSaveResource.java`)**:
  - `POST /api/auth/register` tự động tạo và lưu luôn bản ghi `PlayerSaveEntity` chuẩn Cấp 1 mới tinh trên PostgreSQL (`3.000.000 đ`, `300 L` dầu, `400 kg` đá, `100%` vỏ tàu, 5 hạng mục nâng cấp Cấp `1`, hầm cá trống, thống kê `0`, tọa độ xuất phát `(0, 0, 0)`) và trả trực tiếp `save` trong JSON phản hồi (không trả `save: null`).
  - `POST /api/auth/login` và `GET /api/player/save` cũng tự động khởi tạo bản lưu mặc định an toàn phía Server nếu gặp tài khoản cũ chưa có bản ghi `player_saves`.
- [x] **Tách biệt tuyệt đối Save Offline và Save Cloud ở Frontend (`GameEngine.ts`, `SaveSystem.ts`, `App.tsx`, `AuthModal.tsx`)**:
  - **Loại bỏ hoàn toàn** luồng tự đẩy `localStorage` Offline lên Cloud khi đăng ký hoặc đăng nhập tài khoản mới (chặn lỗ hổng mang tiền/cấp tàu Offline lên Multiplayer).
  - Thêm `storageMode: 'offline' | 'cloud'` trong `GameEngine.ts`:
    - Khi đăng ký/đăng nhập thành công (`applyCloudSaveData`): ghi đè 100% trạng thái trong RAM từ `save` của Server (tiền, tài nguyên, nâng cấp, hầm cá, thời tiết, vị trí, biển số tàu) và **tuyệt đối không đọc/ghi vào key Offline `ngudan_lachquen_save_v1`**.
    - Khi bấm **`Chơi lại từ đầu`** ở chế độ Cloud: reset tàu về Cấp 1 (`3.000.000 đ`) mà không xóa bản lưu Offline, đồng thời gọi ngay `PUT /api/player/save` (bỏ qua debounce 5 giây) để cập nhật PostgreSQL lập tức.
    - Khi bấm **`Đăng xuất`** (hoặc hết hạn phiên 401): xóa token, hủy bộ đệm Cloud và gọi `restoreOfflineSaveOrDefault()` để dọn sạch tàu Cloud khỏi RAM, nạp lại đúng bản lưu Offline của máy (hoặc mặc định Cấp 1) và khôi phục biển số `NA-90268-TS`.
- [x] **Kiểm tra biên dịch cả 2 đầu**: `mvn compile` trong `server/` và `npm run build` trong `client/` đạt 0 lỗi.

---

## Giai đoạn 5 — Bước 6B: Multiplayer Thời Gian Thực qua WebSocket (`/ws/world`)
- [x] **WebSocket Server & Đồng bộ Thế giới chung (`server/`)**:
  - Bổ sung `quarkus-websockets-next` và `quarkus-scheduler` vào `server/pom.xml`.
  - Tạo `WorldClockService.java` quản lý đồng hồ ngày/đêm 12 phút/ngày và chu kỳ thời tiết 4 trạng thái (`CALM`, `BREEZY`, `RAIN`, `STORM` + cảnh báo bão 45s) dùng chung cho toàn ngư trường.
  - Tạo `WorldWebSocket.java` (`/ws/world?token=<authToken>`), `WorldPresenceManager.java` và `PlayerPresence.java`:
    - Xác thực qua Redis `session:<token>` (đóng `4001` khi hết hạn, đóng kết nối cũ `4002` khi mở 2 tab cùng tài khoản), cập nhật số người trực tuyến vào Redis (`online_players`), tự dọn kết nối chết sau `15s`.
    - Nhận `STATE` (~10 Hz) và `HORN` tức thời; broadcast `WORLD_SNAPSHOT` ở tần số **10 Hz** (loại trừ chính người nhận để tiết kiệm băng thông) kèm `PLAYER_JOIN`, `PLAYER_LEAVE`, `PLAYER_HORN`.
- [x] **Client WebSocket & Hiển thị Tàu Người Chơi Khác (`client/`)**:
  - Tạo `client/src/network/MultiplayerClient.ts`: tự tính URL `ws://` / `wss://` theo `ApiClient`, kết nối khi Online & ngắt sạch khi Offline/Đăng xuất, tự kết nối lại theo exponential backoff (`2s → 10s`), gửi `STATE` 10 Hz + gửi tức thời khi bấm còi `H` / bật đèn `L` / thả lưới `F`.
  - Tạo `client/src/engine/multiplayer/RemoteBoatsManager.ts`:
    - Giữ chặt ngân sách hiệu năng: **0 `PointLight`** và tắt hoàn toàn `castShadow` cho tàu khác; bật emissive 8 bóng đèn + 2 halo gọn + **1 đĩa sáng xanh ngọc `AdditiveBlending` bám mặt sóng** khi tàu bạn đánh đèn đêm.
    - Biển tên nổi `[boatCode] · Tên thuyền trưởng` (tự ẩn khi xa `> 260m`), bật radar xoay khi `radarLevel >= 2`, hiển thị đường lưới & phao của tàu bạn khi đang `DEPLOYING`/`HAULING`.
    - Nội suy mượt 60 FPS `(x, z, yaw)` kết hợp độ cao/nghiêng sóng Gerstner thực, đẩy mềm chống xuyên lồng tàu khi áp sát `< 7.5m`, và `dispose()` sạch tài nguyên khi tàu rời phòng.
- [x] **Đồng bộ Thế giới, Còi từ xa, Sonar & HUD (`GameEngine.ts`, `AudioSystem.ts`, `WeatherSystem.ts`, `SonarHUD.tsx`, `MaritimeHUD.tsx`, `App.tsx`)**:
  - Khi Online, `SkySystem` và `WeatherSystem` đồng bộ mượt theo `timeOfDay`, `weather` và đếm ngược bão từ Server; Offline vẫn chạy chu kỳ cục bộ độc lập.
  - `AudioSystem.playRemoteHorn(distance)`: phát tiếng còi hơi tàu khác giảm âm & lọc tần theo khoảng cách trong bán kính `< 280m`.
  - `SonarHUD.tsx`: vẽ biểu tượng **tam giác xanh lam sáng** xoay đúng hướng mũi `yaw` của từng tàu khác trong tầm quét.
  - `MaritimeHUD.tsx`: thêm chip trạng thái `🟢 X tàu ngoài khơi` / `🟡 Đang nối...` / `⚪ Offline` trên thanh trên cùng kèm thông báo Toast khi có tàu mới ra khơi hoặc rời ngư trường.
- [x] **Kiểm tra biên dịch cả 2 đầu**: `mvn compile` trong `server/` (Java 21) và `npm run build` trong `client/` (TypeScript) đều đạt **0 lỗi**.

## Giai đoạn 5 — Bước 6B.5: Vá dứt điểm đồng bộ 2 chiều WebSocket khi F5 & Chống đóng băng tab nền
- [x] **Sửa phía Backend (`WorldWebSocket.java`, `WorldPresenceManager.java`, `PlayerPresence.java`)**:
  - Nạp sẵn tọa độ thật `(boatX, boatZ, boatYaw)` và cấp `lights` / `radar` từ `PlayerSaveEntity` ngay trong `onOpen()` thay vì chờ gói `STATE` đầu tiên.
  - Gửi ngay gói `WORLD_SNAPSHOT` đầy đủ chứa toàn bộ các tàu đang online khác cho session mới mở ngay sau khi xác thực xong (giúp tab vừa F5 thấy tàu cũ trong `< 100ms`).
  - Nâng `STALE_TIMEOUT_MS` từ `15s` lên **`45s`** + hỗ trợ `PING/PONG` để cửa sổ bị che khuất ở nền không bị đá oan khi chuyển qua lại giữa 2 cửa sổ.
  - Đổi toàn bộ phép so sánh loại trừ `playerId` sang `Objects.equals(Long, Long)` chuẩn Java.
- [x] **Sửa phía Frontend (`MultiplayerClient.ts`, `RemoteBoatsManager.ts`, `GameEngine.ts`, `App.tsx`)**:
  - Tách vòng gửi `STATE` 10 Hz (`window.setInterval(..., 100)`) vào thẳng bên trong `MultiplayerClient.ts` (độc lập hoàn toàn với `requestAnimationFrame`), kèm gửi ngay gói `STATE` đầu tiên ngay trong `ws.onopen` và gửi heartbeat khi `visibilitychange`.
  - Chuẩn hóa `RemoteBoatsManager.applySnapshot(players, localPlayerId)` thành nguồn chân lý duy nhất: khóa Map bằng `String(playerId)`, lọc `String(p.playerId) === String(localPlayerId)`, tự động tạo mới ngay tàu chưa có (không lệ thuộc `PLAYER_JOIN`), tự `dispose()` tàu đã rời phòng, và thêm góc tách đẩy mềm xác định khi 2 tàu spawn trùng tâm `(0, 0)`.
  - Chốt thứ tự khởi tạo trong `App.tsx` qua cờ `engineReady`: bảo đảm `GameEngine` & listener `onWorldSnapshot` hoàn tất trước khi `MultiplayerClient.connect()` mở WebSocket sau khi F5 (triệt tiêu race condition mất snapshot đầu tiên).
- [x] **Kiểm tra biên dịch cả 2 đầu**: `mvn compile` trong `server/` và `npm run build` trong `client/` đều đạt **0 lỗi**.

## Giai đoạn 5 — Bước 6B.7: Đại tu luồng Realtime WebSocket 10Hz bất tử & Chẩn đoán mạng (TX/RX/Seq)
- [x] **Khóa chặt kiến trúc Backend (`WorldRoomRegistry.java`, `ActiveClient.java`, `ClientStateMessage.java`, `WorldWebSocket.java`, `WorldClockService.java`)**:
  - **Sửa bug gốc rễ CDI Proxy:** Bỏ hoàn toàn `@Inject WebSocketConnection` dạng field trong `WorldWebSocket.java`, truyền `WebSocketConnection` trực tiếp qua tham số method và lấy instance thật qua `OpenConnections.findById()` để luồng phát nền 10Hz không bao giờ ném `ContextNotActiveException: WebSocketSessionContext is not active`.
  - **Thay `@Scheduled(every = "0.1s")` bằng `ScheduledExecutorService` bất tử (`@Startup` / `@PreDestroy`):** 1 luồng daemon chạy `scheduleAtFixedRate(100ms)` bọc toàn bộ trong `try { ... } catch (Throwable t)` kèm bộ đếm `AtomicLong seq` tăng liên tục, gửi non-blocking có khóa chống chồng gói (`writeInFlight` tránh `TEXT_FULL_WRITING`), đồng bộ cả `weatherNext` và `stormWarningSec`.
  - **Chống React StrictMode xóa nhầm kết nối mới:** Mỗi `ActiveClient` giữ 1 `UUID connectionId` riêng; `onClose`/`onError` chỉ xóa khỏi `clientsByPlayer` khi `current.connectionId.equals(closing.connectionId)`; chỉ dọn kết nối thực sự đã đóng (`!isOpen()`), không đá oan tab nền.
  - Xử lý `STATE` qua DTO `ClientStateMessage` (`@JsonIgnoreProperties(ignoreUnknown = true)`), không lọc theo giờ Client.
- [x] **Khóa chặt Frontend (`MultiplayerClient.ts`, `RemoteBoatsManager.ts`, `GameEngine.ts`, `App.tsx`, `DebugHUD.tsx`)**:
  - Gán `instanceId` cho từng `WebSocket` trong `MultiplayerClient.ts` (bỏ qua mọi callback từ socket cũ của StrictMode); giữ vòng `setInterval(..., 100)` độc lập rAF + gửi ngay `STATE` trong `ws.onopen` và khi bấm `L`/`F`/`G`/`H`.
  - `RemoteBoatsManager.ts` luôn cập nhật đầy đủ tọa độ, góc, đèn, radar, lưới trên mỗi snapshot và snap thẳng khi lệch `> 60m`; `GameEngine.ts` đồng bộ đồng hồ ngày/đêm 1 chiều sạch từ Server khi Online (không để đồng hồ cục bộ tự cộng đánh nhau với Server).
  - Thêm dòng chẩn đoán trực tiếp trong `DebugHUD.tsx` (DEV-only): **`WS: OPEN | TX: <n> | RX: <n> | Tàu khác: <n> | Seq: #<n>`** để kiểm chứng nhịp 10Hz bằng mắt thường trên cả 2 cửa sổ.
- [x] **Kiểm tra biên dịch cả 2 đầu**: `mvn compile` trong `server/` (Java 21) và `npm run build` trong `client/` (TypeScript) đều đạt **0 lỗi**.

## Giai đoạn 5 — Bước 6D: Bộ Đàm Thoại VHF WebRTC Chống Ồn (10 tàu) & Trao Đổi Áp Mạn Nguyên Tử
- [x] **Signaling WebRTC VHF & Dịch vụ Trao đổi Áp mạn trên Backend (`WorldRoomRegistry.java`, `TradeService.java`, `TradeSession.java`, `PlayerPresence.java`)**:
  - Chuyển tiếp gói định tuyến theo `targetPlayerId` (`VOICE_OFFER`, `VOICE_ANSWER`, `VOICE_ICE`, gắn sẵn `fromPlayerId`) và broadcast trạng thái `VOICE_SPEAKING` (+ trường `speaking` trong `WORLD_SNAPSHOT`).
  - Quản lý phiên giao dịch `TradeSession` (`TRADE_INVITE`, `TRADE_ACCEPT`, `TRADE_DECLINE`, `TRADE_UPDATE_OFFER`, `TRADE_CONFIRM`, `TRADE_CANCEL`): tự đặt lại `readyA = readyB = false` mỗi khi một bên sửa đề nghị (chống đổi đồ phút chót), tự hủy khi ngắt kết nối hoặc 2 tàu trôi xa nhau `> 75m`.
  - Thực thi giao dịch **nguyên tử `@Transactional`** trên PostgreSQL (`TradeService.commitAtomicTrade`): kiểm tra không số âm, đủ số dư, và sức chứa sau khi nhận không vượt cấp nâng cấp `hold`/`sonarFuel` của từng tàu; cập nhật đồng thời 2 bản ghi `player_saves` + điểm `lb:money` Redis và đẩy `TRADE_COMPLETED` kèm `PlayerSaveData` mới nhất về cả 2 Client.
- [x] **Bộ Đàm Thoại VHF WebRTC P2P (`client/src/network/VoiceChatClient.ts`, `AudioSystem.ts`, `RemoteBoatsManager.ts`)**:
  - Hỗ trợ tới **10 tàu cùng phòng** (9 kết nối P2P dùng Google STUN miễn phí), xin quyền micro lười khi bấm nói lần đầu với lọc ồn phần cứng (`echoCancellation`, `noiseSuppression`, `autoGainControl`).
  - **Push-to-Talk phím `V`** (và nút giữ `🎙️ VHF` trên Mobile) + tùy chọn mở mic liên tục & thanh trượt **Âm lượng thoại VHF** trong `SettingsModal.tsx`.
  - **Chống ồn, chống vọng & lọc chất âm bộ đàm:** Self-Ducking tự hạ `EngineGain` & `AmbientGain` xuống **`20%`** khi nói rồi hồi mượt trong `0.25s`; tiếng bíp bộ đàm nhẹ đầu/cuối lượt nói; suy giảm âm lượng theo khoảng cách (`100% <= 300m` → `25% > 1200m`); giới hạn tối đa **3 người phát tiếng gần nhất cùng lúc** qua chuỗi `Highpass 300 Hz` → `Lowpass 3200 Hz` → `DynamicsCompressorNode` → `VoiceBus` → `MasterGain`.
  - Xử lý an toàn môi trường không phải HTTPS/từ chối mic (hiện Toast rõ ràng, vẫn nghe được loa người khác, 0 lỗi đỏ); hiện chip `🎙️ [Biển số] đang nói...` và icon sóng âm trên Nameplate tàu khác.
- [x] **Giao diện & Luồng Trao Đổi Áp Mạn (`client/src/ui/TradeModal.tsx`, `MaritimeHUD.tsx`, `TouchControls.tsx`, `BoatController.ts`, `GameEngine.ts`, `App.tsx`)**:
  - Tự phát hiện tàu online trong bán kính `<= 40m`, hiện gợi ý bấm **`[K]`** (hoặc nút `🤝 Trao đổi` trên Mobile) và banner nhận/từ chối lời mời.
  - Modal 2 cột đối xứng (cuộn gọn trên Mobile ngang) cho phép đặt **Tiền (VNĐ)**, **Dầu (L)**, **Đá (kg)** và từng loài **Cá trong hầm**, hiển thị chỗ trống còn lại của đối tác, khóa `WASD` khi đang mở và đồng bộ lại tàu ngay sau khi chốt.
  - Cập nhật phím `V Nói VHF · K Trao đổi` vào bảng gợi ý phím; ẩn gọn nút Mic/Trao đổi khi Offline.
- [x] **Kiểm tra biên dịch cả 2 đầu**: `mvn package -DskipTests` trong `server/` (Java 21) và `npm run build` trong `client/` (TypeScript) đều đạt **0 lỗi**.

---

## Giai đoạn 5 — Bước 6C: Chat Bộ Đàm VHF 16, Bảng Xếp Hạng Redis, Kinh Tế Chống Gian Lận & Cloud Dockerfile (**HOÀN THÀNH GIAI ĐOẠN 5**)
- [x] **Bộ Đàm Chat Chữ Cộng Đồng VHF Kênh 16 (`VhfChatService.java`, `WorldRoomRegistry.java`, `VhfChat.tsx`, `MaritimeHUD.tsx`, `BoatController.ts`, `AudioSystem.ts`)**:
  - Backend hỗ trợ gói `CHAT_SEND` (cắt khoảng trắng thừa, giới hạn `160` ký tự, bỏ tin rỗng, chống spam `1.5s/tin`), lưu **20 tin gần nhất** trong Redis List `vhf:chat:recent` và gửi kèm `CHAT_HISTORY` ngay khi `onOpen`.
  - Phát tin hệ thống (`system: true`) khi tàu mới ra khơi, cảnh báo bão toàn vùng biển (45s trước bão) và khi ngư dân bán mẻ cá lớn (`>= 500 kg`); giữ nguyên 100% gói `VOICE_*` và `TRADE_*` của Bước 6D.
  - Frontend `VhfChat.tsx`: thu gọn mặc định thành nút chip `📻 Chat VHF [T]` (chấm đỏ tin chưa đọc + 2–3 dòng tin mới mờ dần sau 8 giây), nhấn **`T`** hoặc chạm để mở và tự khóa toàn bộ phím điều khiển tàu (`WASD / L / F / H / E / C / R / M / V / K`) khi đang gõ; phát tiếng rè bộ đàm VHF êm nhẹ (`playVhfChatSquelch`) tôn trọng âm lượng SFX & Mute.
- [x] **Bảng Xếp Hạng Ngư Dân Redis Sorted Set (`LeaderboardService.java`, `LeaderboardResource.java`, `LeaderboardModal.tsx`, `App.tsx`)**:
  - Dùng Redis `ZSET` `lb:money` (số dư VNĐ) & `lb:catch_kg` (tổng kg đánh bắt), tự hydrate từ bảng `player_saves` khi khởi động (`@Startup`) và có fallback đọc trực tiếp PostgreSQL nếu Redis trống.
  - Endpoint `GET /api/leaderboard?by=money|catch&limit=10` trả về Top 10 kèm thứ hạng cá nhân của người gọi; cập nhật tức thời sau mỗi lần bán cá, mua nâng cấp, tiếp tế, cứu hộ, giao dịch áp mạn (`TradeService`) và lưu sản lượng cá mới.
  - Frontend `LeaderboardModal.tsx`: mở bằng nút **`🏆 Xếp hạng`** trên thanh trên cùng hoặc phím **`B`**, gồm 2 tab **`Đại gia biển cả (VNĐ)`** và **`Vua đánh bắt (kg)`**, tô nổi bật hàng bản thân + thanh chân trang hiện thứ hạng cá nhân.
- [x] **Xác Thực Kinh Tế Chống Gian Lận Phía Server (`EconomyService.java`, `EconomyResource.java`, `PlayerSaveResource.java`, `ApiClient.ts`, `GameEngine.ts`, `App.tsx`)**:
  - Bổ sung 4 endpoint chuẩn Server-authoritative xác thực toàn bộ giá cá/độ tươi/số lượng/chi phí từ PostgreSQL: `POST /api/economy/sell`, `POST /api/economy/refill`, `POST /api/economy/upgrade`, `POST /api/economy/rescue`.
  - Gia cố `PUT /api/player/save`: khóa chặt `money` và `upgrades` theo giá trị chuẩn trên PostgreSQL (bỏ qua mọi giá trị tiền/nâng cấp bị sửa ở Client), đồng thời kẹp `cargo`/`fuel`/`ice` đúng trần sức chứa cấp nâng cấp hiện tại; tách riêng `POST /api/player/save/reset` cho nút "Chơi lại từ đầu" hợp lệ ở chế độ Online.
  - Khi Online, `App.tsx` đi qua API Server cho mọi giao dịch Cảng cá & Cứu hộ và đồng bộ in-place bằng `GameEngine.applyInPlaceEconomySave()` không đóng Modal hay dịch chuyển tàu; chế độ Offline vẫn vận hành 100% độc lập qua `localStorage`.
- [x] **Chuẩn bị Hạ tầng Deploy Cloud Free-Tier (`server/Dockerfile`, `application.properties`, `client/.env.example`)**:
  - Tạo `server/Dockerfile` multi-stage (Maven Java 21 → JRE 21 Alpine, `-Xms128m -Xmx320m -XX:+UseSerialGC`, đọc biến `$PORT`).
  - Cập nhật `server/src/main/resources/application.properties` hỗ trợ `$PORT`, `CORS_ORIGINS`, `DB_URL` (Neon SSL), `DB_POOL_MAX`, `REDIS_URL` (Upstash `rediss://`) và vẫn tương thích mặc định Docker local.
  - Tạo `client/.env.example` với mẫu `VITE_API_URL=https://your-backend-domain` và chuẩn hóa đường dẫn `ws://`/`wss://` trong `MultiplayerClient.ts`.
- [x] **Cập nhật gợi ý phím & Kiểm tra biên dịch**:
  - Thêm `T Chat VHF · B Xếp hạng` vào thanh gợi ý phím `MaritimeHUD.tsx` (giữ nguyên `V Nói VHF · K Trao đổi`).
  - `mvn -f server/pom.xml package -DskipTests` (Java 21 + `QuarkusAugmentor`) và `npm --prefix client run build` (TypeScript + Vite) đều đạt **0 lỗi**.

---

## Bước tiếp theo (Giai đoạn 6 — Tối ưu hóa & Triển khai Production)
- [ ] Tinh chỉnh hiệu năng (LOD, InstancedMesh, chia chunk bundle Vite), rà soát bảo mật & triển khai thực tế Backend (Render/Fly.io + Neon PostgreSQL + Upstash Redis) và Frontend (Vercel/Cloudflare Pages).
