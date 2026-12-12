import SwiftUI
import UIKit

/// Desktop'taki HOME_WIDGETS'ın (src/components/homeWidgets.jsx) native
/// karşılığı — sürükle-bırak ızgara yerine dikey bir liste, ama masaüstündeki
/// gibi widget'lar kaldırılıp yeniden eklenebiliyor (bkz. HomeWidgetPreferences,
/// "Düzenle" butonu). Kapsam dışı bırakılanlar (bilinçli): "İzin Dönüşü
/// Bekleyen Randevular" (verimli çekmek için ayrı bir backend ucu gerekir,
/// telefonda tüm randevu tablosunu taramak istemedik) ve "Gün Sonu Özeti"
/// (sadece yönetici, düşük öncelik).

struct HomeView: View {
    @Environment(AppState.self) private var appState
    @Environment(TabRouter.self) private var router

    @State private var todayAppts: [Appointment] = []
    @State private var tomorrowAppts: [Appointment] = []
    @State private var weekAppts: [Appointment] = []
    @State private var quotes: [Quote] = []
    @State private var checkouts: [PartCheckout] = []
    @State private var technicians: [Technician] = []
    @State private var lowStockItems: [StockItem] = []
    @State private var showCreateAppointment = false
    @State private var showQuickSale = false
    @State private var widgetPrefs = HomeWidgetPreferences()
    @State private var isEditingWidgets = false
    @State private var showAddWidgetSheet = false
    @State private var showProfile = false
    @State private var loadError: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Merhaba, \(appState.currentUser?.name ?? "")")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)

                    if let loadError {
                        Text(loadError)
                            .font(.footnote)
                            .foregroundStyle(.orange)
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
                    }

                    quickActionsRow

                    statsStrip

                    ForEach(widgetPrefs.visible, id: \.self) { id in
                        editableWidget(id) { widgetContent(for: id) }
                    }

                    if isEditingWidgets && !widgetPrefs.hidden.isEmpty {
                        Button {
                            showAddWidgetSheet = true
                        } label: {
                            Label("Widget Ekle", systemImage: "plus.circle.fill")
                                .font(.subheadline.bold())
                                .frame(maxWidth: .infinity)
                                .padding(14)
                                .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
                        }
                    }
                }
                .padding(16)
            }
            .background(Color(.systemGroupedBackground))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(isEditingWidgets ? "Bitti" : "Düzenle") {
                        withAnimation { isEditingWidgets.toggle() }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showProfile = true
                    } label: {
                        avatarThumbnail
                    }
                }
            }
            .sheet(isPresented: $showProfile) {
                NavigationStack {
                    ProfileView()
                }
            }
            .sheet(isPresented: $showCreateAppointment) {
                NavigationStack {
                    AppointmentCreateView(onCreated: { showCreateAppointment = false; Task { await load() } })
                }
            }
            .sheet(isPresented: $showQuickSale) {
                NavigationStack {
                    QuickSaleView()
                }
            }
            .sheet(isPresented: $showAddWidgetSheet) {
                NavigationStack {
                    List(widgetPrefs.hidden, id: \.self) { id in
                        Button {
                            withAnimation { widgetPrefs.add(id) }
                            if widgetPrefs.hidden.isEmpty { showAddWidgetSheet = false }
                        } label: {
                            HStack {
                                Text(id.title).foregroundStyle(.primary)
                                Spacer()
                                Image(systemName: "plus.circle.fill").foregroundStyle(.green)
                            }
                        }
                    }
                    .navigationTitle("Widget Ekle")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button("Kapat") { showAddWidgetSheet = false }
                        }
                    }
                }
            }
            .task { await load() }
            .refreshable { await load() }
        }
    }

    /// Düzenleme modundayken her widget'ın sol üst köşesine iOS'un kendi ana
    /// ekran simgesi kaldırma davranışıyla aynı kırmızı "−" rozetini ekler.
    @ViewBuilder
    private func editableWidget<Content: View>(_ id: HomeWidgetID, @ViewBuilder content: () -> Content) -> some View {
        ZStack(alignment: .topLeading) {
            content()
                // Düzenleme modundayken widget'ın kendi dokunma eylemi (ör.
                // sekmeye geçiş) hâlâ tetiklenebiliyordu — kullanıcı "−"
                // rozetine değil de gövdeye dokununca istemeden başka bir
                // sekmeye atılıyordu. Düzenlerken içeriği tamamen dokunmaya
                // kapatıyoruz, sadece kaldırma rozeti tepki veriyor.
                .allowsHitTesting(!isEditingWidgets)
                .opacity(isEditingWidgets ? 0.6 : 1)
            if isEditingWidgets {
                Button {
                    withAnimation { widgetPrefs.remove(id) }
                } label: {
                    Image(systemName: "minus.circle.fill")
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .red)
                        .font(.title2)
                        .background(Circle().fill(.white))
                }
                .offset(x: -8, y: -8)
            }
        }
    }

    @ViewBuilder
    private func widgetContent(for id: HomeWidgetID) -> some View {
        switch id {
        case .program:
            ProgramWidgetView()

        case .todayAppointments:
            HomeWidgetCard(title: "Bugünün Randevuları", systemImage: "calendar.badge.clock", tint: .blue) {
                router.selection = .appointments
            } content: {
                Text("\(todayAppts.count)").font(.system(size: 34, weight: .bold))
                HStack(spacing: 10) {
                    statPill("✔ \(todayAppts.filter { $0.status == "completed" }.count) tamamlandı")
                    statPill("➜ \(todayAppts.filter { $0.status == "routed" }.count) yolda")
                    statPill("⏳ \(todayAppts.filter { $0.status == "pending" }.count) bekliyor")
                }
                let urgent = todayAppts.filter { $0.urgency == "acil" && $0.status != "completed" && $0.status != "cancelled" }.count
                if urgent > 0 {
                    Text("\(urgent) acil").font(.caption.bold()).foregroundStyle(.white)
                        .padding(.horizontal, 8).padding(.vertical, 3).background(.red, in: Capsule())
                }
                upcomingList(todayAppts)
            }

        case .tomorrowAppointments:
            HomeWidgetCard(title: "Yarının Randevuları", systemImage: "calendar.badge.plus", tint: .green) {
                router.selection = .appointments
            } content: {
                Text("\(tomorrowAppts.count)").font(.system(size: 34, weight: .bold))
                let notRouted = tomorrowAppts.filter { $0.status == "pending" }.count
                if notRouted > 0 {
                    Text("\(notRouted) iş henüz rotalanmadı").font(.caption.bold()).foregroundStyle(.white)
                        .padding(.horizontal, 8).padding(.vertical, 3).background(.orange, in: Capsule())
                }
                upcomingList(tomorrowAppts)
            }

        case .lowStock:
            HomeWidgetCard(title: "Az Stoklu Ürünler", systemImage: "shippingbox.fill", tint: .orange) {
                router.selection = .stock
            } content: {
                if lowStockItems.isEmpty {
                    Label("Az stoklu ürün yok.", systemImage: "checkmark.circle.fill").foregroundStyle(.green).font(.subheadline)
                } else {
                    ForEach(lowStockItems.prefix(5)) { item in
                        HStack {
                            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.red).font(.caption)
                            Text(item.name ?? item.code ?? "(isimsiz)").font(.subheadline)
                            Spacer()
                            Text("\(Int(item.quantity ?? 0)) \(item.unit ?? "adet")").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    if lowStockItems.count > 5 {
                        Text("+\(lowStockItems.count - 5) ürün daha").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }

        case .quotes:
            HomeWidgetCard(title: "Fiyat Teklifleri", systemImage: "doc.text.fill", tint: .gray) {
                router.selection = .more
            } content: {
                if quotes.isEmpty {
                    Text("Henüz teklif oluşturulmadı.").font(.subheadline).foregroundStyle(.secondary)
                } else {
                    ForEach(quotes.prefix(5)) { q in
                        HStack {
                            VStack(alignment: .leading) {
                                Text(q.customerName ?? "(isimsiz)").font(.subheadline)
                                Text([q.quoteNo, q.quoteDate.map { trDate($0) }].compactMap { $0 }.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                        }
                    }
                }
            }

        case .checkouts:
            HomeWidgetCard(title: "Mutabakatı Bekleyen Zimmetler", systemImage: "exclamationmark.triangle.fill", tint: .red) {
                router.selection = .more
            } content: {
                if overdueCheckouts.isEmpty {
                    Label("Bekleyen mutabakat yok.", systemImage: "checkmark.circle.fill").foregroundStyle(.green).font(.subheadline)
                } else {
                    // Teknisyene göre gruplu: aynı kişi alt alta tekrarlanmasın.
                    let groups = Dictionary(grouping: overdueCheckouts, by: { $0.technicianId ?? "" })
                        .map { (techId: $0.key, items: $0.value, oldest: $0.value.compactMap(\.date).min() ?? "") }
                        .sorted { $0.oldest < $1.oldest }
                    ForEach(groups.prefix(5), id: \.techId) { g in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(technicians.first { $0.id == g.techId }?.name ?? "Bilinmeyen teknisyen").font(.subheadline)
                                Text("En eskisi: \(trDate(g.oldest))").font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text("\(g.items.count) zimmet")
                                .font(.caption.bold()).foregroundStyle(.red)
                                .padding(.horizontal, 8).padding(.vertical, 3)
                                .background(.red.opacity(0.12), in: Capsule())
                        }
                    }
                }
            }
        }
    }

    /// Widget içindeki sıradaki (tamamlanmamış) en fazla 3 randevu: teknisyen rengi + müşteri + şikâyet.
    @ViewBuilder
    private func upcomingList(_ list: [Appointment]) -> some View {
        let upcoming = list
            .filter { $0.status != "completed" && $0.status != "cancelled" }
            .sorted { ($0.stopOrder ?? 999) < ($1.stopOrder ?? 999) }
            .prefix(3)
        if !upcoming.isEmpty {
            Divider()
            ForEach(Array(upcoming)) { a in
                HStack(spacing: 8) {
                    Circle().fill(technicianColor(a.assignedTechnicianId, in: technicians)).frame(width: 8, height: 8)
                    Text(a.customerName ?? "(isimsiz)").font(.subheadline).lineLimit(1)
                    if a.urgency == "acil" {
                        Text("Acil").font(.caption2.bold()).foregroundStyle(.red)
                    }
                    if let c = a.complaint?.split(separator: "\n").first, !c.isEmpty {
                        Text("· \(c)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
            }
        }
    }

    private var overdueCheckouts: [PartCheckout] {
        let today = todayISODate()
        return checkouts.filter { $0.status == "outstanding" && ($0.date ?? "") < today }
    }

    @ViewBuilder
    private func statPill(_ text: String) -> some View {
        Text(text).font(.caption).foregroundStyle(.secondary)
    }

    private var pendingCollection: Double {
        todayAppts
            .filter { $0.status != "cancelled" && $0.feeAmount != nil && $0.feePaid != true }
            .reduce(0) { $0 + ($1.feeAmount ?? 0) }
    }

    private var weekCompletionRate: Int {
        let relevant = weekAppts.filter { $0.status != "cancelled" }
        guard !relevant.isEmpty else { return 0 }
        let completed = relevant.filter { $0.status == "completed" }.count
        return Int((Double(completed) / Double(relevant.count) * 100).rounded())
    }

    // 2×2 gösterge ızgarası: büyük ince rakam, küçük etiket, altında tek satır açıklama.
    private var statsStrip: some View {
        let today = todayAppts.filter { $0.status != "cancelled" }
        let done = today.filter { $0.status == "completed" }.count
        return Grid(horizontalSpacing: 10, verticalSpacing: 10) {
            GridRow {
                statTile(value: "\(today.count)", label: "Bugünkü randevu",
                         detail: today.isEmpty ? "Boş gün" : "\(done) tamamlandı", color: .primary)
                statTile(value: pendingCollection.formatted(.currency(code: "TRY").locale(Locale(identifier: "tr_TR")).precision(.fractionLength(0))),
                         label: "Bekleyen tahsilat", detail: "Bugünkü randevulardan", color: pendingCollection == 0 ? .green : .primary)
            }
            GridRow {
                statTile(value: "%\(weekCompletionRate)", label: "Bu hafta", detail: "tamamlanan randevu", color: .primary)
                statTile(value: "\(lowStockItems.count)", label: "Kritik stok",
                         detail: lowStockItems.isEmpty ? "Sorun yok" : "ürün azaldı", color: lowStockItems.isEmpty ? .green : .red)
            }
        }
    }

    private func statTile(value: String, label: String, detail: String, color: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption).foregroundStyle(.secondary)
            Text(value).font(.system(size: 30, weight: .light).monospacedDigit()).foregroundStyle(color)
                .lineLimit(1).minimumScaleFactor(0.6)
            Text(detail).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
    }

    // Hızlı işlemler: ofiste en sık yapılan dört iş.
    private var quickActionsRow: some View {
        HStack(spacing: 10) {
            quickActionButton(title: "Randevu", systemImage: "calendar.badge.plus", tint: .blue) {
                showCreateAppointment = true
            }
            quickActionButton(title: "Satış", systemImage: "turkishlirasign.circle.fill", tint: .green) {
                showQuickSale = true
            }
            quickActionButton(title: "Barkod", systemImage: "barcode.viewfinder", tint: .orange) {
                router.pendingStockScan = true
                router.selection = .stock
            }
            quickActionButton(title: "Müşteri Ara", systemImage: "person.crop.circle.badge.magnifyingglass", tint: .purple) {
                router.pendingAppointmentSearch = true
                router.selection = .appointments
            }
        }
    }

    private func quickActionButton(title: String, systemImage: String, tint: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 6) {
                Image(systemName: systemImage)
                    .font(.title2)
                    .foregroundStyle(tint)
                Text(title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private var avatarThumbnail: some View {
        if let photo = appState.currentUser?.photo, let data = Data(base64Encoded: base64Payload(photo)), let uiImage = UIImage(data: data) {
            Image(uiImage: uiImage)
                .resizable()
                .scaledToFill()
                .frame(width: 30, height: 30)
                .clipShape(Circle())
        } else {
            Text(String(appState.currentUser?.name.first ?? "?"))
                .font(.caption.bold())
                .foregroundStyle(.white)
                .frame(width: 30, height: 30)
                .background(.tint, in: Circle())
        }
    }

    /// Her istek ayrı ayrı try/catch'e alınıyor ki biri başarısız olsa bile
    /// diğerlerinin sonucu kullanılabilsin (ör. sadece quotes ucu geçici
    /// olarak çöktüğünde randevular hâlâ görünsün) — eskiden hepsi `try?`
    /// ile sessizce yutulup ekran "boş" görünüyordu, kullanıcı hiç uyarılmıyordu.
    private func load() async {
        loadError = nil
        var anyFailed = false
        let today = todayISODate()
        let tomorrow = isoDate(daysFromToday: 1)
        async let todayReq: [Appointment] = APIClient.shared.get("/appointments/by-date/\(today)")
        async let tomorrowReq: [Appointment] = APIClient.shared.get("/appointments/by-date/\(tomorrow)")
        async let weekReq: [[Appointment]] = withThrowingTaskGroup(of: (Int, [Appointment]).self) { group in
            for offset in 0...6 {
                group.addTask {
                    let date = isoDate(daysFromToday: -offset)
                    let appts: [Appointment] = (try? await APIClient.shared.get("/appointments/by-date/\(date)")) ?? []
                    return (offset, appts)
                }
            }
            var results = [Int: [Appointment]]()
            for try await (offset, appts) in group { results[offset] = appts }
            return (0...6).map { results[$0] ?? [] }
        }
        async let quotesReq: [Quote] = APIClient.shared.get("/quotes")
        async let checkoutsReq: [PartCheckout] = APIClient.shared.get("/part-checkouts")
        async let techsReq: [Technician] = APIClient.shared.get("/technicians")
        async let stockReq = StockCache.shared.all()

        do { todayAppts = try await todayReq } catch { anyFailed = true; todayAppts = [] }
        do { tomorrowAppts = try await tomorrowReq } catch { anyFailed = true; tomorrowAppts = [] }
        do { weekAppts = (try await weekReq).flatMap { $0 } } catch { anyFailed = true; weekAppts = [] }
        do {
            quotes = (try await quotesReq).sorted { (($0.quoteDate ?? ""), ($0.quoteNo ?? "")) > (($1.quoteDate ?? ""), ($1.quoteNo ?? "")) }
        } catch { anyFailed = true; quotes = [] }
        do { checkouts = try await checkoutsReq } catch { anyFailed = true; checkouts = [] }
        do { technicians = try await techsReq } catch { anyFailed = true; technicians = [] }
        do {
            let stock = try await stockReq
            // "Kritik Stok": katalogdan gelen ve hiç stoğa girmemiş (0) binlerce ürün
            // sayılmaz — yalnız minimum eşiği tanımlanıp altına düşenler ya da stoğu 1–2'ye inenler.
            lowStockItems = stock.filter { item in
                let qty = item.quantity ?? 0
                if let threshold = item.lowStockThreshold { return qty <= threshold }
                return qty > 0 && qty <= 2
            }
        } catch {
            anyFailed = true
            lowStockItems = []
        }
        if anyFailed {
            loadError = "Bazı veriler yüklenemedi, lütfen bağlantınızı kontrol edip tekrar deneyin."
        }
    }
}

/// Backend'den gelen `data:image/jpeg;base64,...` data-URL'inden saf base64
/// gövdesini ayırır — `Data(base64Encoded:)` "data:" önekiyle çalışmaz.
func base64Payload(_ dataURL: String) -> String {
    guard let commaIndex = dataURL.firstIndex(of: ",") else { return dataURL }
    return String(dataURL[dataURL.index(after: commaIndex)...])
}

func isoDate(daysFromToday offset: Int) -> String {
    let date = Calendar.current.date(byAdding: .day, value: offset, to: Date()) ?? Date()
    let formatter = DateFormatter()
    formatter.dateFormat = "yyyy-MM-dd"
    formatter.timeZone = .current
    return formatter.string(from: date)
}

func todayISODate() -> String {
    isoDate(daysFromToday: 0)
}

/// Anasayfa widget'larının kimliği — kullanıcı bir widget'ı kaldırınca hangi
/// widget'ların hâlâ eklenebilir olduğunu bilmek için CaseIterable.
enum HomeWidgetID: String, CaseIterable, Codable, Hashable {
    case program, todayAppointments, tomorrowAppointments, lowStock, quotes, checkouts

    var title: String {
        switch self {
        case .program: return "Haftalık Program"
        case .todayAppointments: return "Bugünün Randevuları"
        case .tomorrowAppointments: return "Yarının Randevuları"
        case .lowStock: return "Az Stoklu Ürünler"
        case .quotes: return "Fiyat Teklifleri"
        case .checkouts: return "Mutabakatı Bekleyen Zimmetler"
        }
    }
}

/// Hangi widget'ların görünür olduğunu ve sırasını cihazda saklar — sunucuda
/// bir karşılığı yok, tamamen bu telefona özel bir tercih (bkz. AppLockState
/// ile aynı desen).
@Observable
final class HomeWidgetPreferences {
    private(set) var visible: [HomeWidgetID]
    private static let key = "sita-yapi-home-widgets-v1"

    init() {
        if let data = UserDefaults.standard.data(forKey: Self.key),
           let saved = try? JSONDecoder().decode([HomeWidgetID].self, from: data) {
            visible = saved
        } else {
            visible = HomeWidgetID.allCases
        }
    }

    var hidden: [HomeWidgetID] {
        HomeWidgetID.allCases.filter { !visible.contains($0) }
    }

    func remove(_ id: HomeWidgetID) {
        visible.removeAll { $0 == id }
        persist()
    }

    func add(_ id: HomeWidgetID) {
        guard !visible.contains(id) else { return }
        visible.append(id)
        persist()
    }

    private func persist() {
        if let data = try? JSONEncoder().encode(visible) {
            UserDefaults.standard.set(data, forKey: Self.key)
        }
    }
}

private struct HomeWidgetCard<Content: View>: View {
    let title: String
    let systemImage: String
    let tint: Color
    let onTap: () -> Void
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button(action: onTap) {
                Label(title, systemImage: systemImage)
                    .font(.subheadline.bold())
                    .foregroundStyle(tint)
            }
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
    }
}

/// ~10 binlik stok listesinin web sürümündeki gibi tek seferlik önbelleği.
actor StockCache {
    static let shared = StockCache()
    private var cached: [StockItem]?
    // StockView'daki arama her tuş vuruşunda .task(id: query) ile önceki
    // aramayı iptal edip yeniden başlatıyor (bkz. doğru debounce davranışı).
    // ~10 binlik liste dev sunucusunda (Supabase'den her seferinde taze
    // çekildiği için) ilk seferinde birkaç saniye sürebiliyor — kullanıcı bu
    // süre dolmadan yazmaya devam ederse istek hiç tamamlanma fırsatı
    // bulamıyordu (her tuş vuruşu bir öncekini iptal ediyordu), arama
    // sonsuza dek "çalışmıyor" gibi görünüyordu. Çözüm: asıl ağ isteğini
    // AYRI, yapılandırılmamış bir Task içinde başlatıyoruz — bu, onu
    // başlatan çağıranın (arama task'ının) iptalinden etkilenmiyor, bu
    // yüzden art arda gelen tuş vuruşları ne kadar isteği iptal ederse
    // etsin, en baştaki indirme arka planda kesintisiz tamamlanıp önbelleği
    // dolduruyor.
    private var inFlightTask: Task<[StockItem], Error>?

    func all() async throws -> [StockItem] {
        if let cached { return cached }
        if let inFlightTask { return try await inFlightTask.value }
        return try await reload()
    }

    /// Önbellek tek seferlik dolduktan sonra sonsuza dek eskiyordu — başka
    /// bir cihazdan/masaüstünden yapılan stok değişiklikleri hiç
    /// yansımıyordu. Liste ekranlarındaki "aşağı çek" (.refreshable) bunu
    /// çağırıp önbelleği gerçekten tazeliyor.
    @discardableResult
    func reload() async throws -> [StockItem] {
        if let inFlightTask { return try await inFlightTask.value }
        let task = Task<[StockItem], Error> {
            try await APIClient.shared.get("/stock")
        }
        inFlightTask = task
        defer { inFlightTask = nil }
        let items = try await task.value
        cached = items
        return items
    }

    /// Kaydedilen ürünü önbellekte yerinde günceller — 10 binlik listeyi
    /// yeniden indirmeden; liste bir sonraki açılışta güncel kopyayı gösterir.
    func upsert(_ item: StockItem) {
        guard var items = cached else { return }
        if let idx = items.firstIndex(where: { $0.id == item.id }) { items[idx] = item } else { items.append(item) }
        cached = items
    }

    /// Silinen ürün önbellekten de çıksın; yoksa arama ve liste onu uygulama
    /// kapanana kadar göstermeye devam ediyordu (2026-12-12, canlıda yaşandı).
    func remove(id: String) {
        cached?.removeAll { $0.id == id }
    }

    func invalidate(id: String, newQuantity: Double) {
        guard var items = cached, let idx = items.firstIndex(where: { $0.id == id }) else { return }
        items[idx].quantity = newQuantity
        cached = items
    }
}
