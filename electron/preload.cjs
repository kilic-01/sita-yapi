const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  isDevDb: () => ipcRenderer.invoke("env:isDevDb"),
  getAppVersion: () => ipcRenderer.invoke("app:getVersion"),
  getSystemIdleSeconds: () => ipcRenderer.invoke("system:idleSeconds"),
  getScreensaverImage: () => ipcRenderer.invoke("screensaver:image"),

  listAppointments: () => ipcRenderer.invoke("appointments:list"),
  addAppointment: (input) => ipcRenderer.invoke("appointments:add", input),
  updateAppointment: (id, patch) =>
    ipcRenderer.invoke("appointments:update", { id, patch }),
  deleteAppointment: (id, actingUserId) => ipcRenderer.invoke("appointments:delete", { id, actingUserId }),
  setAppointmentStatus: (id, status, actingUserId) =>
    ipcRenderer.invoke("appointments:setStatus", { id, status, actingUserId }),
  reassignAppointment: (id, technicianId, actingUserId) =>
    ipcRenderer.invoke("appointments:reassign", { id, technicianId, actingUserId }),
  holdAppointmentForLeave: (id, actingUserId) =>
    ipcRenderer.invoke("appointments:holdForLeave", { id, actingUserId }),

  listPendingParts: () => ipcRenderer.invoke("pendingParts:list"),
  addPendingPart: (input) => ipcRenderer.invoke("pendingParts:add", input),
  updatePendingPart: (id, patch) => ipcRenderer.invoke("pendingParts:update", { id, patch }),
  deletePendingPart: (id, actingUserId) => ipcRenderer.invoke("pendingParts:delete", { id, actingUserId }),
  markPendingPartReminderSent: (id, userId) =>
    ipcRenderer.invoke("pendingParts:markReminderSent", { id, userId }),

  listPartCheckouts: () => ipcRenderer.invoke("partCheckouts:list"),
  addPartCheckout: (input) => ipcRenderer.invoke("partCheckouts:add", input),
  reconcilePartCheckout: (id, patch) => ipcRenderer.invoke("partCheckouts:reconcile", { id, patch }),
  updatePartCheckout: (id, patch) => ipcRenderer.invoke("partCheckouts:update", { id, patch }),
  deletePartCheckout: (id, actingUserId) => ipcRenderer.invoke("partCheckouts:delete", { id, actingUserId }),

  listFeeEntries: () => ipcRenderer.invoke("feeEntries:list"),
  addFeeEntry: (input) => ipcRenderer.invoke("feeEntries:add", input),
  updateFeeEntry: (id, patch) => ipcRenderer.invoke("feeEntries:update", { id, patch }),
  deleteFeeEntry: (id, actingUserId) => ipcRenderer.invoke("feeEntries:delete", { id, actingUserId }),

  listTechnicians: () => ipcRenderer.invoke("technicians:list"),
  setTechnicians: (list, actingUserId) => ipcRenderer.invoke("technicians:set", { list, actingUserId }),

  listOfficeStaff: () => ipcRenderer.invoke("officeStaff:list"),
  setOfficeStaff: (list, actingUserId) => ipcRenderer.invoke("officeStaff:set", { list, actingUserId }),

  listHolidays: () => ipcRenderer.invoke("holidays:list"),
  setHolidays: (list, actingUserId) => ipcRenderer.invoke("holidays:set", { list, actingUserId }),

  listVehicles: () => ipcRenderer.invoke("vehicles:list"),
  setVehicles: (list, actingUserId) => ipcRenderer.invoke("vehicles:set", { list, actingUserId }),

  getSettings: (actingUserId) => ipcRenderer.invoke("settings:get", actingUserId),
  updateSettings: (patch, actingUserId) => ipcRenderer.invoke("settings:update", { patch, actingUserId }),

  buildRoutes: (scheduledDate, actingUserId) =>
    ipcRenderer.invoke("routes:build", { scheduledDate, actingUserId }),

  getShopLocation: () => ipcRenderer.invoke("shop:location"),
  addSale: (input) => ipcRenderer.invoke("sales:add", input),
  getGoogleMapsApiKey: () => ipcRenderer.invoke("maps:getApiKey"),
  getIdleLockConfig: () => ipcRenderer.invoke("settings:getIdleLockConfig"),
  getMapUsageCount: () => ipcRenderer.invoke("maps:getUsageCount"),
  incrementMapUsageCount: () => ipcRenderer.invoke("maps:incrementUsageCount"),

  syncFuelTransactions: (actingUserId) => ipcRenderer.invoke("fuel:sync", { actingUserId }),
  listFuelTransactions: () => ipcRenderer.invoke("fuel:list"),
  listFuelDevices: () => ipcRenderer.invoke("fuel:devices:list"),
  addManualFuelEntry: (input) => ipcRenderer.invoke("fuel:manual:add", input),
  updateManualFuelEntry: (id, patch) => ipcRenderer.invoke("fuel:manual:update", { id, patch }),
  deleteManualFuelEntry: (id, actingUserId) => ipcRenderer.invoke("fuel:manual:delete", { id, actingUserId }),

  listUsers: () => ipcRenderer.invoke("users:list"),
  addUser: (name, password, role, hiddenTabs, settingsSections, actingUserId) =>
    ipcRenderer.invoke("users:add", { name, password, role, hiddenTabs, settingsSections, actingUserId }),
  updateUser: (id, patch, actingUserId) => ipcRenderer.invoke("users:update", { id, patch, actingUserId }),
  deleteUser: (id, actingUserId) => ipcRenderer.invoke("users:delete", { id, actingUserId }),
  login: (name, password) => ipcRenderer.invoke("auth:login", { name, password }),
  flushStorage: () => ipcRenderer.invoke("app:flushStorage"),

  listActivityLog: (opts, actingUserId) => ipcRenderer.invoke("activityLog:list", opts, actingUserId),

  printCurrent: (opts) => ipcRenderer.invoke("print:current", opts),

  callPhone: (phoneNumber) => ipcRenderer.invoke("system:callPhone", phoneNumber),

  listDepots: () => ipcRenderer.invoke("depots:list"),
  setDepots: (list, actingUserId) => ipcRenderer.invoke("depots:set", { list, actingUserId }),

  listStockItems: () => ipcRenderer.invoke("stock:list"),
  setStockItems: (list, actingUserId) => ipcRenderer.invoke("stock:set", { list, actingUserId }),
  addStockItem: (item, actingUserId) => ipcRenderer.invoke("stock:add", { item, actingUserId }),
  updateStockItem: (id, patch, actingUserId) => ipcRenderer.invoke("stock:update", { id, patch, actingUserId }),
  deleteStockItem: (id, actingUserId) => ipcRenderer.invoke("stock:delete", { id, actingUserId }),
  listStockItemDepots: (stockItemId) => ipcRenderer.invoke("stock:depots:list", stockItemId),
  listStockItemDepotsFor: (stockItemIds) => ipcRenderer.invoke("stock:depots:listFor", stockItemIds),
  setStockItemDepotQuantity: (stockItemId, depotId, quantity, actingUserId) =>
    ipcRenderer.invoke("stock:depots:set", { stockItemId, depotId, quantity, actingUserId }),
  removeStockItemDepot: (stockItemId, depotId, actingUserId) =>
    ipcRenderer.invoke("stock:depots:remove", { stockItemId, depotId, actingUserId }),
  getStockItemActivity: (stockItemId) => ipcRenderer.invoke("stock:activity", stockItemId),
  syncVitraStockImages: (actingUserId) => ipcRenderer.invoke("stock:syncVitraImages", actingUserId),
  transferStockItemDepot: (stockItemId, fromDepotId, toDepotId, qty, actingUserId) =>
    ipcRenderer.invoke("stock:depots:transfer", { stockItemId, fromDepotId, toDepotId, qty, actingUserId }),

  b2bListDealers: () => ipcRenderer.invoke("b2b:listDealers"),
  b2bAddDealer: (input, actingUserId) => ipcRenderer.invoke("b2b:addDealer", { input, actingUserId }),
  b2bUpdateDealer: (id, patch, actingUserId) => ipcRenderer.invoke("b2b:updateDealer", { id, patch, actingUserId }),
  b2bResetDealerPassword: (id, actingUserId) => ipcRenderer.invoke("b2b:resetDealerPassword", { id, actingUserId }),
  b2bCatalog: (params) => ipcRenderer.invoke("b2b:catalog", params),
  b2bFacets: () => ipcRenderer.invoke("b2b:facets"),

  listSuppliers: () => ipcRenderer.invoke("suppliers:list"),
  setSuppliers: (list, actingUserId) => ipcRenderer.invoke("suppliers:set", { list, actingUserId }),
  showSupplier: (url, bounds, supplierId, searchCode) =>
    ipcRenderer.invoke("suppliers:show", { url, bounds, supplierId, searchCode }),
  setSupplierBounds: (bounds) => ipcRenderer.invoke("suppliers:setBounds", bounds),
  hideSupplier: () => ipcRenderer.invoke("suppliers:hide"),
  reloadSupplierView: () => ipcRenderer.invoke("suppliers:reload"),
  searchAllSuppliers: (code) => ipcRenderer.invoke("suppliers:searchAll", { code }),
  warmSuppliers: () => ipcRenderer.invoke("suppliers:warmAll"),

  initWhatsApp: () => ipcRenderer.invoke("whatsapp:init"),
  showWhatsApp: (bounds) => ipcRenderer.invoke("whatsapp:show", bounds),
  setWhatsAppBounds: (bounds) => ipcRenderer.invoke("whatsapp:setBounds", bounds),
  hideWhatsApp: () => ipcRenderer.invoke("whatsapp:hide"),
  reloadWhatsApp: () => ipcRenderer.invoke("whatsapp:reload"),

  // WhatsApp Web'deki toplam okunmamış mesaj sayısı değiştiğinde çağrılır
  // (birkaç saniyede bir taranıyor) — callback(count) alır.
  onWhatsAppUnreadCount: (callback) => {
    const listener = (_e, count) => callback(count);
    ipcRenderer.on("whatsapp:unreadCount", listener);
    return () => ipcRenderer.removeListener("whatsapp:unreadCount", listener);
  },

  listQuotes: () => ipcRenderer.invoke("quotes:list"),
  addQuote: (input) => ipcRenderer.invoke("quotes:add", input),
  updateQuote: (id, patch) => ipcRenderer.invoke("quotes:update", { id, patch }),
  deleteQuote: (id, actingUserId) => ipcRenderer.invoke("quotes:delete", { id, actingUserId }),
  generateQuotePdf: (defaultFileName) => ipcRenderer.invoke("quotes:generatePdf", { defaultFileName }),
  openQuoteMailClient: (email, subject, body, pdfPath) =>
    ipcRenderer.invoke("quotes:openMailClient", { email, subject, body, pdfPath }),
  openQuoteWhatsapp: (phone, text, pdfPath) =>
    ipcRenderer.invoke("quotes:openWhatsapp", { phone, text, pdfPath }),
  openMapLocation: (placeId, lat, lng) => ipcRenderer.invoke("maps:openLocation", { placeId, lat, lng }),

  listIncomingOrders: () => ipcRenderer.invoke("incomingOrders:list"),
  addIncomingOrder: (input) => ipcRenderer.invoke("incomingOrders:add", input),
  updateIncomingOrder: (id, patch) => ipcRenderer.invoke("incomingOrders:update", { id, patch }),
  deleteIncomingOrder: (id, actingUserId) =>
    ipcRenderer.invoke("incomingOrders:delete", { id, actingUserId }),
  markIncomingOrderReminderNotified: (id, userId) =>
    ipcRenderer.invoke("incomingOrders:markReminderNotified", { id, userId }),
  dismissIncomingOrderReminder: (id, userId) =>
    ipcRenderer.invoke("incomingOrders:dismissReminder", { id, userId }),

  listMessagesFor: (userId) => ipcRenderer.invoke("messages:listFor", userId),
  sendMessage: (senderId, recipientId, body) =>
    ipcRenderer.invoke("messages:send", { senderId, recipientId, body }),
  markMessagesRead: (currentUserId, otherUserId) =>
    ipcRenderer.invoke("messages:markRead", { currentUserId, otherUserId }),
  deleteMessage: (id, actingUserId) => ipcRenderer.invoke("messages:delete", { id, actingUserId }),

  getCameraSettings: () => ipcRenderer.invoke("cameras:getSettings"),
  updateCameraSettings: (list, actingUserId) => ipcRenderer.invoke("cameras:updateSettings", { list, actingUserId }),
  startCamera: (dvrId, channelId) => ipcRenderer.invoke("cameras:start", { dvrId, channelId }),
  stopCamera: (dvrId, channelId) => ipcRenderer.invoke("cameras:stop", { dvrId, channelId }),

  // Başka bir bilgisayardan veri değiştiğinde (Supabase Realtime) çağrılır —
  // callback({ table }) alır. Aboneliği iptal eden bir fonksiyon döner.
  onDataChanged: (callback) => {
    const listener = (_e, payload) => callback(payload);
    ipcRenderer.on("data:changed", listener);
    return () => ipcRenderer.removeListener("data:changed", listener);
  },

  // Supabase Realtime bağlantı durumu değiştiğinde çağrılır —
  // callback({ status }) alır ("SUBSCRIBED"/"TIMED_OUT"/"CHANNEL_ERROR"/"CLOSED").
  onSyncStatusChange: (callback) => {
    const listener = (_e, payload) => callback(payload);
    ipcRenderer.on("sync:status", listener);
    return () => ipcRenderer.removeListener("sync:status", listener);
  },

  // Ofisteki TV'ye (Mi Stick) ürün yayını — bkz. electron/db.js broadcastToTv.
  broadcastToTv: (item, actingUserId) => ipcRenderer.invoke("tv:broadcast", { item, actingUserId }),
  broadcastQuoteToTv: (quote, totals, actingUserId) =>
    ipcRenderer.invoke("tv:broadcastQuote", { quote, totals, actingUserId }),
  broadcastVitraProductToTv: (input, actingUserId) =>
    ipcRenderer.invoke("tv:broadcastVitra", { input, actingUserId }),
  broadcastRoutesToTv: (routes, actingUserId) => ipcRenderer.invoke("tv:broadcastRoutes", { routes, actingUserId }),
  clearTv: () => ipcRenderer.invoke("tv:clear"),
  listTvDevices: () => ipcRenderer.invoke("tv:devices"),
  broadcastDashboardToTv: (actingUserId) => ipcRenderer.invoke("tv:broadcastDashboard", actingUserId),
  saveTvDevice: (tvId, cfg, actingUserId) => ipcRenderer.invoke("tv:saveDevice", { tvId, cfg, actingUserId }),
  setTvTarget: (tvId) => ipcRenderer.invoke("tv:setTarget", tvId),
  getTvTarget: () => ipcRenderer.invoke("tv:getTarget"),
  listTvCollections: () => ipcRenderer.invoke("tv:collections"),
  getTvShowcase: (actingUserId) => ipcRenderer.invoke("tv:getShowcase", actingUserId),
  saveTvShowcase: (config, actingUserId) => ipcRenderer.invoke("tv:saveShowcase", { config, actingUserId }),
  lookupTvFeatured: (code, actingUserId) => ipcRenderer.invoke("tv:lookupFeatured", { code, actingUserId }),
  uploadTvImage: (dataUrl, actingUserId) => ipcRenderer.invoke("tv:uploadImage", { dataUrl, actingUserId }),
  refreshRoutesOnTv: (input) => ipcRenderer.invoke("tv:refreshRoutes", input),
  refreshQuoteOnTv: (quote, totals) => ipcRenderer.invoke("tv:refreshQuote", { quote, totals }),
  requestTvUpdateCheck: (actingUserId) => ipcRenderer.invoke("tv:checkUpdate", actingUserId),
  approveTvPairing: (tvId, code, actingUserId) => ipcRenderer.invoke("tv:approvePairing", { tvId, code, actingUserId }),
  unpairTv: (tvId, actingUserId) => ipcRenderer.invoke("tv:unpair", { tvId, actingUserId }),
  // callback({ pairing: [{ tvId, code, name, version }] }) — eşleştirme bekleyen TV'ler
  onTvPairingChange: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("tv:pairing", listener);
    return () => ipcRenderer.removeListener("tv:pairing", listener);
  },
  // callback({ online: [{ tvId, name, mode, version }] })
  onTvPresenceChange: (callback) => {
    const listener = (_e, payload) => callback(payload);
    ipcRenderer.on("tv:presence", listener);
    return () => ipcRenderer.removeListener("tv:presence", listener);
  },
  getCurrentTvPayload: () => ipcRenderer.invoke("tv:current"),
  // Başka bir bilgisayarın/telefonun TV yayını — callback({ payload })
  getRemoteTvPayload: () => ipcRenderer.invoke("tv:remote"),
  onTvRemoteStateChange: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("tv:remote", listener);
    return () => ipcRenderer.removeListener("tv:remote", listener);
  },
  // callback({ payload }) alır — payload null ise bu bilgisayar yayında değil.
  onTvStateChange: (callback) => {
    const listener = (_e, payload) => callback(payload);
    ipcRenderer.on("tv:state", listener);
    return () => ipcRenderer.removeListener("tv:state", listener);
  },

  exportBackup: (actingUserId) => ipcRenderer.invoke("backup:export", actingUserId),

  // Tedarikçi sitesinde otomatik giriş için kullanıcı adı/şifre alanı
  // bulunamadığında (site değişmiş, 2FA vb.) çağrılır — callback({ supplierId }) alır.
  onSupplierAutofillFailed: (callback) => {
    const listener = (_e, payload) => callback(payload);
    ipcRenderer.on("suppliers:autofillFailed", listener);
    return () => ipcRenderer.removeListener("suppliers:autofillFailed", listener);
  },

  platform: "electron",
});
