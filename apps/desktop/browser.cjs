function webAddress(value, typed = false) {
  if (typeof value !== "string" || value.length > 8192 || /[\x00-\x1f\x7f\\]/.test(value)) return;
  let address = value.trim();
  if (!/^https?:\/\//i.test(address)) {
    if (!typed || !/^(?:localhost|[\w-]+(?:\.[\w-]+)+|\[[0-9a-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(address)) return;
    address = "https://" + address;
  }
  try {
    const url = new URL(address);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch { /* The address bar reports a validation message. */ }
}

function viewportBounds(rect, win) {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
  const [width, height] = win.getContentSize();
  const zoom = win.webContents.getZoomFactor();
  const x = Math.max(0, Math.round(rect.x * zoom));
  const y = Math.max(0, Math.round(rect.y * zoom));
  const right = Math.min(width, Math.round((rect.x + rect.width) * zoom));
  const bottom = Math.min(height, Math.round((rect.y + rect.height) * zoom));
  if (right > x && bottom > y) return { x, y, width: right - x, height: bottom - y };
}

function pageSelection(params) {
  if (params.isEditable || (params.formControlType && params.formControlType !== "none")) return;
  const text = params.selectionText;
  if (typeof text !== "string" || !text.trim()) return;
  if (Buffer.byteLength(text) > 64 * 1024) return {error:"Choose up to 64 KiB of page text."};
  if (!text.isWellFormed() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text)) return {error:"Choose readable page text."};
  return {text};
}

function createBrowserPane(win, notify, captureSelectionTarget, openQuickFile) {
  const {Menu, WebContentsView, session} = require("electron");
  let view, region, mounted = false, disposed = false;
  let url = "", title = "", error = "", notice = "", failedUrl;
  let selectionEpoch = 0, selectionMenu;

  function invalidateSelection() {
    ++selectionEpoch;
    if (selectionMenu && !win.isDestroyed()) selectionMenu.closePopup(win);
    selectionMenu = undefined;
  }

  function report() {
    if (disposed || win.isDestroyed()) return;
    const contents = view?.webContents;
    const history = contents?.navigationHistory;
    notify({url, title, error, notice, loading: !!contents?.isLoadingMainFrame(),
      canGoBack: !!history?.canGoBack(), canGoForward: !!history?.canGoForward()});
  }
  function fail(message) { error = message; notice = ""; report(); }

  function layout() {
    if (!view || win.isDestroyed()) return;
    const bounds = viewportBounds(region, win);
    if (bounds) {
      view.setBounds(bounds);
      if (!mounted) win.contentView.addChildView(view);
      mounted = true;
    } else if (mounted) {
      invalidateSelection();
      win.contentView.removeChildView(view);
      mounted = false;
    }
  }

  function prepare() {
    if (view) return view.webContents;
    const isolated = session.fromPartition("codefactory-browser-" + win.id, {cache:false});
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    isolated.setDevicePermissionHandler(() => false);
    isolated.setDisplayMediaRequestHandler((_request, respond) => respond({}));
    view = new WebContentsView({webPreferences: {
      session: isolated, sandbox:true, contextIsolation:true, nodeIntegration:false,
      webSecurity:true, webviewTag:false, navigateOnDragDrop:false, disableDialogs:true,
    }});
    const contents = view.webContents;
    contents.on("before-input-event", (event,input) => {
      if (mounted && openQuickFile && input.type === "keyDown" && input.key.toLowerCase() === "p" &&
          input.control && !input.alt && !input.shift && !input.meta) {
        event.preventDefault();
        win.webContents.focus();
        openQuickFile();
      }
    });
    contents.on("context-menu", (event, params) => {
      invalidateSelection();
      const selected = pageSelection(params);
      if (!mounted || !selected || !captureSelectionTarget) return;
      const frame = params.frame, epoch = selectionEpoch;
      if (!frame || frame.isDestroyed() || frame.detached) return;
      const attach = captureSelectionTarget();
      const menu = Menu.buildFromTemplate([{
        id:"add-browser-selection", label:"Add selection to conversation", enabled:!!attach,
        click:async () => {
          if (epoch !== selectionEpoch || !mounted || disposed || win.isDestroyed() || frame.isDestroyed() || frame.detached || !attach) return;
          ++selectionEpoch;
          if (selected.error) return fail(selected.error);
          try {
            await attach(selected.text);
            if (!disposed && !win.isDestroyed()) {
              error = ""; notice = "Selection added to this conversation."; report();
            }
          }
          catch (cause) { fail(cause.message || "Could not attach the selected text."); }
        },
      }]);
      event.preventDefault();
      selectionMenu = menu;
      menu.popup({window:win,callback:() => {if (selectionMenu === menu) selectionMenu = undefined;}});
    });
    isolated.on("will-download", blockDownload);
    contents.once("destroyed", () => {
      isolated.removeListener("will-download", blockDownload);
      void isolated.clearStorageData().catch(() => {});
    });
    contents.on("select-client-certificate", (event, _url, _certificates, respond) => {
      event.preventDefault();
      respond();
    });
    contents.setWindowOpenHandler(() => {
      fail("This link requested a new window. Open its web address in this pane.");
      return {action:"deny"};
    });
    const checkNavigation = event => {
      if (!webAddress(event.url)) {
        event.preventDefault();
        if (event.isMainFrame) fail("This pane opens HTTP and HTTPS web pages.");
      }
    };
    contents.on("will-frame-navigate", checkNavigation);
    contents.on("will-redirect", checkNavigation);
    contents.on("did-start-navigation", event => {
      invalidateSelection();
      const target = event.isMainFrame && webAddress(event.url);
      if (target) {url = target; error = notice = ""; failedUrl = undefined; report();}
    });
    contents.on("did-navigate", (_event, target) => {
      if (webAddress(target)) {url = target; title = contents.getTitle(); report();}
    });
    contents.on("did-navigate-in-page", (_event, target, main) => {
      invalidateSelection();
      if (main && webAddress(target)) {url = target; report();}
    });
    contents.on("page-title-updated", (_event, value) => {title = value.slice(0, 256); report();});
    contents.on("did-start-loading", report);
    contents.on("did-stop-loading", report);
    contents.on("did-fail-load", (_event, code, _description, target, main) => {
      if (main && code !== -3 && webAddress(target)) loadFailed(target);
    });
    contents.on("render-process-gone", () => {invalidateSelection(); loadFailed(url);});
    layout();
    return contents;
  }
  function blockDownload(event) {
    event.preventDefault();
    fail("Downloads are disabled in this pane.");
  }
  function loadFailed(target) {
    url = failedUrl = target;
    title = "";
    fail("Page could not be loaded. Check the address and connection, then reload.");
  }
  function navigate(value) {
    const target = webAddress(value, true);
    if (!target) {fail("Enter an HTTP or HTTPS web address without a username or password."); return;}
    const contents = prepare();
    url = target; title = ""; error = notice = ""; failedUrl = undefined;
    report();
    contents.loadURL(target).catch(reason => {
      if (!disposed && url === target && reason.code !== "ERR_ABORTED" && reason.errno !== -3) loadFailed(target);
    });
  }
  function handle(message) {
    if (disposed || win.isDestroyed()) return;
    const contents = view?.webContents;
    switch (message?.action) {
      case "state": report(); break;
      case "layout": region = message.bounds; layout(); break;
      case "hide": region = undefined; layout(); break;
      case "navigate": navigate(message.url); break;
      case "back": if (contents?.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); break;
      case "forward": if (contents?.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); break;
      case "reload": if (failedUrl) navigate(failedUrl); else contents?.reload(); break;
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    invalidateSelection();
    region = undefined;
    layout();
    if (view && !view.webContents.isDestroyed()) view.webContents.close({waitForBeforeUnload:false});
  }
  return {handle, dispose};
}

module.exports = {createBrowserPane, pageSelection, webAddress, viewportBounds};
