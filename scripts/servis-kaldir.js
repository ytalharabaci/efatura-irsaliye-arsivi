'use strict';

// EFaturaArsivServisi Windows Service'ini kaldırır.
// Normal terminalden çalıştırılabilir (tek UAC onayı): npm run servis:kaldir

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Service } = require('node-windows');
const { ensureElevated } = require('./yonetici-izni');

ensureElevated(__filename);

// 1.8.0 ve öncesinde servis doğrudan app.js'i çalıştırıyordu.
const KOK = path.join(__dirname, '..');
const eskiKurulum = fs.existsSync(path.join(KOK, 'src', 'server', 'daemon')) && !fs.existsSync(path.join(KOK, 'daemon'));

const svc = new Service({
  name: 'EFaturaArsivServisi',
  script: eskiKurulum ? path.join(KOK, 'src', 'server', 'app.js') : path.join(KOK, 'baslat.js'),
});

function forceRemoveService() {
  const names = ['efaturaarsivservisi.exe', 'EFaturaArsivServisi', 'efaturaarsivservisi'];
  for (const name of names) {
    try { execFileSync('sc.exe', ['stop', name], { stdio: 'ignore' }); } catch { /* ignore */ }
    try { execFileSync('sc.exe', ['delete', name], { stdio: 'ignore' }); } catch { /* ignore */ }
  }
  try {
    execFileSync('netsh', ['advfirewall', 'firewall', 'delete', 'rule', 'name=EFaturaArsivi'], { stdio: 'ignore' });
    console.log('Güvenlik duvarı kuralı kaldırıldı (EFaturaArsivi).');
  } catch { /* kural yoktu */ }
}

svc.on('uninstall', () => {
  console.log('Servis (node-windows) kaldırıldı.');
  forceRemoveService();
});

// Servis başka klasörden kurulmuş ya da dosyaları silinmiş olabilir.
svc.on('alreadyuninstalled', forceRemoveService);

svc.on('error', (err) => {
  console.log('node-windows kaldırıcı uyarısı:', err && err.message ? err.message : err);
  console.log('Servis sc.exe ile doğrudan kaldırılıyor...');
  forceRemoveService();
});

try {
  svc.uninstall();
} catch (err) {
  console.log('Servis kaldırma hatası:', err.message);
  forceRemoveService();
}
