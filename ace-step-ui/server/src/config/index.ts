import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { randomBytes } from 'crypto';
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'fs';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Auto-generate JWT secret if none is provided and none was previously persisted.
// The generated secret is written to .env so it survives server restarts and existing
// tokens remain valid.  This prevents anyone who reads the source code from forging
// tokens when the app is exposed on a LAN.
function resolveJwtSecret(): string {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET !== 'ace-step-ui-local-secret') {
    return process.env.JWT_SECRET;
  }

  const envPath = path.join(__dirname, '../../.env');
  if (existsSync(envPath)) {
    const envContent = readFileSync(envPath, 'utf-8');
    const match = envContent.match(/^JWT_SECRET=(.+)$/m);
    if (match && match[1].trim() && match[1].trim() !== 'ace-step-ui-local-secret') {
      return match[1].trim();
    }
  }

  // Generate a cryptographically random 48-byte hex secret
  const generated = randomBytes(48).toString('hex');

  try {
    if (existsSync(envPath)) {
      appendFileSync(envPath, `\n# Auto-generated JWT secret (do not share)\nJWT_SECRET=${generated}\n`);
    } else {
      const envDir = path.dirname(envPath);
      if (!existsSync(envDir)) mkdirSync(envDir, { recursive: true });
      writeFileSync(envPath, `# Auto-generated JWT secret (do not share)\nJWT_SECRET=${generated}\n`);
    }
  } catch (err) {
    console.warn('[Config] Could not persist JWT_SECRET to .env, using in-memory value:', err);
  }

  return generated;
}

export const config = {
  port: parseInt(process.env.PORT || '3001', 10),
  nodeEnv: process.env.NODE_ENV || 'development',

  // SQLite database
  database: {
    path: process.env.DATABASE_PATH || path.join(__dirname, '../../data/acestep.db'),
  },

  // ACE-Step API (local)
  acestep: {
    apiUrl: process.env.ACESTEP_API_URL || 'http://localhost:8001',
  },

  // Pexels (optional - for video backgrounds)
  pexels: {
    apiKey: process.env.PEXELS_API_KEY || '',
  },

  // Frontend URL
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',

  // Storage (local only)
  storage: {
    provider: 'local' as const,
    audioDir: process.env.AUDIO_DIR || path.join(__dirname, '../../public/audio'),
  },

  // Training datasets (inside ACE-Step-1.5 so Gradio can access them)
  datasets: {
    dir: process.env.DATASETS_DIR || path.join(__dirname, '../../../ACE-Step-1.5/datasets'),
    uploadsDir: process.env.DATASETS_UPLOADS_DIR || path.join(__dirname, '../../../ACE-Step-1.5/datasets/uploads'),
  },

  // JWT — auto-generated on first run, persisted to .env
  jwt: {
    secret: resolveJwtSecret(),
    expiresIn: '365d',
  },
};
