const launchCandidate = require("./launch-candidate.cjs");

// These two workflows deliberately hide and restore their native windows.
// On busy Windows desktops the GPU compositor can stop delivering frames
// even after show(). Keep software rendering local to these fixtures.
function launch({executablePath,env}) {
  const args=process.platform==="win32" ? ["--disable-gpu"] : [];
  return launchCandidate({executablePath,env,args});
}

async function restoreWindow(native) {
  // The DOM can report visible while a hidden Electron window has no frames
  // for Playwright's pointer stability checks.
  await native.evaluate(win=>{
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

module.exports = {launch,restoreWindow};
