import { deployDownloadsPortal } from './deploy-netlify.mjs';

deployDownloadsPortal().catch((err) => {
  console.error('❌ Deploy failed:', err);
  process.exit(1);
});

