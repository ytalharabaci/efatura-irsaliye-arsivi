'use strict';

// yedek-al.js'yi her gün belirli saatte çalıştıran Windows Görev Zamanlayıcı
// görevi oluşturur. Yedek, .env'deki BACKUP_DIR'e, yoksa %OneDrive%\EFaturaArsivYedek
// klasörüne yazılır ve OneDrive bunu kendisi buluta senkronlar.
//
// Kullanım: npm run gorev:yedek-kur
// Saat değiştirmek için: $env:BACKUP_TIME='23:30'; npm run gorev:yedek-kur

const path = require('path');
try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* ayar dosyası yok */ }
const { execFileSync } = require('child_process');

const TASK_NAME = 'EFaturaArsivYedek';
const projectRoot = path.join(__dirname, '..');
const time = process.env.BACKUP_TIME || '21:00';
const scriptPath = path.join(projectRoot, 'scripts', 'yedek-al.js');
const taskCommand = `"${process.execPath}" --experimental-sqlite "${scriptPath}"`;

execFileSync('schtasks', [
  '/Create',
  '/TN', TASK_NAME,
  '/TR', taskCommand,
  '/SC', 'DAILY',
  '/ST', time,
  '/F',
], { stdio: 'inherit', cwd: projectRoot });

console.log(`Zamanlanmış yedek görevi oluşturuldu: ${TASK_NAME}`);
console.log(`Her gün ${time} → ${process.env.BACKUP_DIR || '%OneDrive%\\EFaturaArsivYedek'} (varsayılan 14 yedek tutulur)`);
