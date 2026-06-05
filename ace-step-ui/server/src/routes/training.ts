import { Router, Request, Response } from 'express';
import { authMiddleware, AuthenticatedRequest } from '../middleware/auth.js';
import { config } from '../config/index.js';
import { resolvePythonPath } from '../services/acestep.js';
import multer from 'multer';
import path from 'path';
import { existsSync, readdirSync, statSync, readFileSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { execFileSync, spawn } from 'child_process';
import { randomUUID } from 'crypto';

const router = Router();

// ═══════════════════════════════════════════════════════════════════════════════
// Constants
// ═══════════════════════════════════════════════════════════════════════════════

const AUDIO_EXTENSIONS = ['.wav', '.mp3', '.flac', '.ogg', '.opus'];
const ACESTEP_API = config.acestep.apiUrl;

// ═══════════════════════════════════════════════════════════════════════════════
// Multer config for audio upload
// ═══════════════════════════════════════════════════════════════════════════════

const audioStorage = multer.diskStorage({
  destination: async (_req: Request, _file, cb) => {
    const datasetName = (_req.body?.datasetName as string) || 'default';
    const dest = path.join(config.datasets.uploadsDir, datasetName);
    try {
      await mkdir(dest, { recursive: true });
      cb(null, dest);
    } catch (err) {
      cb(err as Error, dest);
    }
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const base = path.basename(file.originalname, ext);
    const safeName = base.replace(/[^a-zA-Z0-9_\-. ]/g, '_');
    cb(null, `${safeName}${ext}`);
  },
});

const audioUpload = multer({
  storage: audioStorage,
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (AUDIO_EXTENSIONS.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${ext}. Allowed: ${AUDIO_EXTENSIONS.join(', ')}`));
    }
  },
});

// ═══════════════════════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════════════════════

function getAudioDuration(filePath: string): number {
  try {
    const result = execFileSync('ffprobe', [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      filePath
    ], { encoding: 'utf-8', timeout: 10000 });
    const duration = parseFloat(result.trim());
    return isNaN(duration) ? 0 : Math.round(duration);
  } catch {
    return 0;
  }
}

function getAceStepDir(): string {
  const envPath = process.env.ACESTEP_PATH;
  if (envPath) {
    return path.isAbsolute(envPath) ? envPath : path.resolve(process.cwd(), envPath);
  }
  return path.resolve(config.datasets.dir, '..');
}

/** Call ACE-Step REST API and unwrap the standard response envelope. */
async function callAceStepAPI(method: string, endpoint: string, body?: unknown, signal?: AbortSignal): Promise<{ ok: boolean; data: any; error?: string; code: number }> {
  const url = `${ACESTEP_API}${endpoint}`;
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    const json = await res.json() as any;
    if (json.code === 200 || res.ok) {
      return { ok: true, data: json.data, code: json.code || res.status };
    }
    return { ok: false, data: null, error: json.error || json.detail || `API error ${res.status}`, code: json.code || res.status };
  } catch (err: any) {
    return { ok: false, data: null, error: err.message || 'ACE-Step API unreachable', code: 0 };
  }
}

/** Convert a REST sample object to the frontend's TrainingSample format. */
function toTrainingSample(sample: any): any {
  return {
    audio: sample.audio_path || sample.audio || null,
    filename: sample.filename || '',
    caption: sample.caption || '',
    genre: sample.genre || '',
    promptOverride: sample.prompt_override ?? 'Use Global Ratio',
    lyrics: sample.lyrics || '',
    bpm: sample.bpm ?? null,
    key: sample.keyscale || sample.key || '',
    timeSignature: sample.timesignature || sample.time_signature || '',
    duration: sample.duration ?? 0,
    language: sample.language || 'unknown',
    instrumental: sample.is_instrumental ?? sample.instrumental ?? true,
    rawLyrics: sample.raw_lyrics || sample.rawLyrics || '',
  };
}

/** Build Gradio-compatible dataframe from REST samples array. */
function toDataframe(samples: any[]): { headers: string[]; data: any[][] } {
  const headers = ['#', 'Filename', 'Duration', 'Lyrics', 'Labeled', 'BPM', 'Key', 'Caption'];
  const data = samples.map((s: any, i: number) => [
    i + 1,
    s.filename || '',
    `${s.duration ?? 0}s`,
    (s.lyrics || '').slice(0, 50) + ((s.lyrics || '').length > 50 ? '...' : ''),
    s.labeled ? '✅' : '❌',
    s.bpm || '',
    s.keyscale || '',
    (s.caption || '').slice(0, 50),
  ]);
  return { headers, data };
}

/** Extract dataset settings from REST response or provide defaults. */
function toDatasetSettings(data: any, defaults?: Partial<{ datasetName: string; customTag: string; tagPosition: string; allInstrumental: boolean; genreRatio: number }>): any {
  return {
    datasetName: data?.dataset_name || defaults?.datasetName || 'my_lora_dataset',
    customTag: data?.custom_tag ?? defaults?.customTag ?? '',
    tagPosition: data?.tag_position ?? defaults?.tagPosition ?? 'replace',
    allInstrumental: data?.all_instrumental ?? defaults?.allInstrumental ?? true,
    genreRatio: data?.genre_ratio ?? defaults?.genreRatio ?? 0,
  };
}

/** Poll an async ACE-Step task until completion. Returns task data. */
async function pollAceStepTask(
  statusEndpoint: string,
  intervalMs = 3000,
  maxWaitMs = 600_000,
): Promise<{ ok: boolean; data: any; error?: string }> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, intervalMs));
    const res = await callAceStepAPI('GET', statusEndpoint);
    if (!res.ok) return { ok: false, data: null, error: res.error };

    const taskData = res.data;
    if (taskData.status === 'completed') {
      return { ok: true, data: taskData };
    }
    if (taskData.status === 'failed') {
      return { ok: false, data: taskData, error: taskData.error || taskData.progress || 'Task failed' };
    }
  }
  return { ok: false, data: null, error: 'Task timed out after 10 minutes' };
}

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/upload-audio
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/upload-audio', authMiddleware, audioUpload.array('audio', 50), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const files = req.files as Express.Multer.File[];
    if (!files || files.length === 0) {
      res.status(400).json({ error: 'No audio files uploaded' });
      return;
    }
    const datasetName = (req.body?.datasetName as string) || 'default';
    const uploadDir = path.join(config.datasets.uploadsDir, datasetName);
    res.json({
      files: files.map(f => ({ filename: f.filename, originalName: f.originalname, size: f.size, path: f.path })),
      uploadDir,
      count: files.length,
    });
  } catch (error) {
    console.error('[Training] Upload audio error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Upload failed' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/build-dataset — Scan uploaded audio and create dataset
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/build-dataset', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      datasetName = 'my_lora_dataset',
      customTag = '',
      tagPosition = 'prepend',
      allInstrumental = true,
    } = req.body;

    const audioDir = path.join(config.datasets.uploadsDir, datasetName);
    if (!existsSync(audioDir)) {
      res.status(400).json({ error: `Audio directory not found: uploads/${datasetName}` });
      return;
    }

    // Scan for audio files locally (for the dataframe preview)
    const entries = readdirSync(audioDir);
    const audioFiles = entries.filter(f => AUDIO_EXTENSIONS.includes(path.extname(f).toLowerCase()));
    if (audioFiles.length === 0) {
      res.status(400).json({ error: 'No audio files found in directory' });
      return;
    }

    // Call ACE-Step REST to scan and store builder state
    const apiResult = await callAceStepAPI('POST', '/v1/dataset/scan', {
      audio_dir: audioDir,
      dataset_name: datasetName,
      custom_tag: customTag,
      tag_position: tagPosition,
      all_instrumental: allInstrumental,
    });

    if (!apiResult.ok) {
      // Fallback: build locally if ACE-Step is unreachable
      console.warn('[Training] ACE-Step scan failed, building dataset locally:', apiResult.error);
    }

    const samples = apiResult.ok ? (apiResult.data?.samples || []) : [];
    const dataframe = toDataframe(samples.length > 0 ? samples : audioFiles.map(filename => {
      const audioPath = path.join(audioDir, filename);
      const duration = getAudioDuration(audioPath);
      return { filename, duration, lyrics: allInstrumental ? '[Instrumental]' : '', labeled: false, bpm: null, keyscale: '', caption: '' };
    }));

    const firstSample = samples.length > 0 ? toTrainingSample(samples[0]) : {
      audio: null, filename: audioFiles[0] || '', caption: '', genre: '',
      promptOverride: 'Use Global Ratio', lyrics: allInstrumental ? '[Instrumental]' : '',
      bpm: null, key: '', timeSignature: '', duration: 0, language: 'instrumental',
      instrumental: allInstrumental, rawLyrics: '',
    };

    // Also save a JSON file locally for reference
    const jsonPath = path.join(config.datasets.dir, `${datasetName}.json`);
    try {
      await mkdir(config.datasets.dir, { recursive: true });
      const localSamples = audioFiles.map(filename => {
        const audioPath = path.join(audioDir, filename);
        const duration = getAudioDuration(audioPath);
        const baseName = path.basename(filename, path.extname(filename));
        let rawLyrics = '';
        const lyricsPath = path.join(audioDir, `${baseName}.txt`);
        if (existsSync(lyricsPath)) {
          try { rawLyrics = readFileSync(lyricsPath, 'utf-8').trim(); } catch { /* ignore */ }
        }
        const isInstrumental = allInstrumental || !rawLyrics;
        return {
          id: randomUUID().slice(0, 8), audio_path: audioPath, filename, caption: '', genre: '',
          lyrics: isInstrumental ? '[Instrumental]' : rawLyrics, raw_lyrics: rawLyrics,
          formatted_lyrics: '', bpm: null, keyscale: '', timesignature: '', duration,
          language: isInstrumental ? 'instrumental' : 'unknown', is_instrumental: isInstrumental,
          custom_tag: customTag, labeled: false, prompt_override: null,
        };
      });
      const dataset = {
        metadata: { name: datasetName, custom_tag: customTag, tag_position: tagPosition, created_at: new Date().toISOString(), num_samples: localSamples.length, all_instrumental: allInstrumental, genre_ratio: 0 },
        samples: localSamples,
      };
      await writeFile(jsonPath, JSON.stringify(dataset, null, 2), 'utf-8');
    } catch (e) {
      console.warn('[Training] Failed to save local JSON:', e);
    }

    res.json({
      status: apiResult.ok ? (apiResult.data?.message || `Dataset created with ${audioFiles.length} samples`) : `Dataset built locally (${audioFiles.length} samples). ACE-Step: ${apiResult.error}`,
      dataframe,
      sampleCount: audioFiles.length,
      sample: firstSample,
      settings: toDatasetSettings(apiResult.data, { datasetName, customTag, tagPosition, allInstrumental }),
      datasetPath: jsonPath,
    });
  } catch (error) {
    console.error('[Training] Build dataset error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to build dataset' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/training/audio — Proxy audio files from datasets directory
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/audio', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    let filePath: string;
    const aceStepDir = getAceStepDir();

    if (req.query.path) {
      filePath = req.query.path as string;
    } else if (req.query.file) {
      filePath = path.join(config.datasets.dir, req.query.file as string);
    } else {
      res.status(400).json({ error: 'path or file parameter required' });
      return;
    }

    const resolved = path.resolve(filePath);
    if (resolved.includes('..') || !resolved.startsWith(aceStepDir)) {
      res.status(403).json({ error: 'Access denied: path outside ACE-Step directory' });
      return;
    }

    if (!existsSync(resolved)) {
      res.status(404).json({ error: 'Audio file not found' });
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const mimeTypes: Record<string, string> = {
      '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.opus': 'audio/opus',
    };

    res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream');
    res.sendFile(resolved);
  } catch (error) {
    console.error('[Training] Audio proxy error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to serve audio' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/preprocess — Preprocess dataset to tensors (async via REST)
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/preprocess', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { datasetPath, outputDir } = req.body;
    if (!datasetPath) {
      res.status(400).json({ error: 'datasetPath is required' });
      return;
    }

    const resolvedOutput = outputDir || path.join(config.datasets.dir, 'preprocessed_tensors');

    // Try async REST API first
    const startResult = await callAceStepAPI('POST', '/v1/dataset/preprocess_async', {
      output_dir: resolvedOutput,
      skip_existing: false,
    });

    if (startResult.ok) {
      const taskId = startResult.data?.task_id;
      if (taskId) {
        // Poll for completion
        const pollResult = await pollAceStepTask(`/v1/dataset/preprocess_status/${taskId}`, 5000, 600_000);
        if (pollResult.ok) {
          res.json({
            status: pollResult.data?.progress || 'Preprocessing complete',
            message: pollResult.data?.result?.message || pollResult.data?.progress,
            output_files: pollResult.data?.result?.num_tensors,
          });
          return;
        }
        // Poll failed — return the error
        res.status(500).json({
          error: pollResult.error || 'Preprocessing failed',
          status: pollResult.data?.progress || 'Failed',
        });
        return;
      }
      // No task_id (edge case: 0 samples)
      res.json({ status: startResult.data?.message || 'No samples to preprocess', message: startResult.data?.message });
      return;
    }

    // Fallback: synchronous REST API
    console.warn('[Training] Async preprocess failed, trying sync REST:', startResult.error);
    const syncResult = await callAceStepAPI('POST', '/v1/dataset/preprocess', {
      output_dir: resolvedOutput,
      skip_existing: false,
    }, AbortSignal.timeout(600_000));

    if (syncResult.ok) {
      res.json({
        status: syncResult.data?.message || 'Preprocessing complete',
        message: syncResult.data?.message,
        output_files: syncResult.data?.num_tensors,
      });
      return;
    }

    // Fallback: Python spawn (last resort)
    console.warn('[Training] REST preprocess failed, falling back to Python spawn:', syncResult.error);
    const aceStepDir = getAceStepDir();
    const scriptPath = path.resolve(__dirname, '../../scripts/preprocess_dataset.py');
    const pythonPath = resolvePythonPath(aceStepDir);

    const child = spawn(pythonPath, [scriptPath, '--dataset', datasetPath, '--output', resolvedOutput, '--json'], {
      cwd: aceStepDir,
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data: Buffer) => { stdout += data.toString(); });
    child.stderr.on('data', (data: Buffer) => { stderr += data.toString(); });

    child.on('close', (code: number | null) => {
      if (code === 0) {
        try {
          const result = JSON.parse(stdout.trim().split('\n').pop() || '{}');
          res.json({ status: 'Preprocessing complete', ...result });
        } catch {
          res.json({ status: 'Preprocessing complete', output: stdout.trim() });
        }
      } else {
        res.status(500).json({ error: 'Preprocessing failed', code, stderr: stderr.trim(), stdout: stdout.trim() });
      }
    });

    child.on('error', (err: Error) => {
      res.status(500).json({ error: `Failed to spawn process: ${err.message}` });
    });
  } catch (error) {
    console.error('[Training] Preprocess error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Preprocessing failed' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/scan-directory — Scan a directory for audio files
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/scan-directory', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      audioDir,
      datasetName = 'my_lora_dataset',
      customTag = '',
      tagPosition = 'prepend',
      allInstrumental = true,
    } = req.body;

    if (!audioDir || typeof audioDir !== 'string') {
      res.status(400).json({ error: 'audioDir is required' });
      return;
    }

    const aceStepDir = getAceStepDir();
    const resolvedDir = path.isAbsolute(audioDir) ? audioDir : path.resolve(aceStepDir, audioDir);

    if (!existsSync(resolvedDir)) {
      res.status(400).json({ error: `Directory not found: ${audioDir}` });
      return;
    }

    // Call ACE-Step REST to scan and store builder state
    const apiResult = await callAceStepAPI('POST', '/v1/dataset/scan', {
      audio_dir: resolvedDir,
      dataset_name: datasetName,
      custom_tag: customTag,
      tag_position: tagPosition,
      all_instrumental: allInstrumental,
    });

    if (apiResult.ok) {
      const samples = apiResult.data?.samples || [];
      res.json({
        status: apiResult.data?.message || `Found ${samples.length} audio files`,
        dataframe: toDataframe(samples),
        sampleCount: samples.length,
        audioDir: resolvedDir,
      });
      return;
    }

    // Fallback: local scan if ACE-Step is unreachable
    console.warn('[Training] ACE-Step scan failed, falling back to local:', apiResult.error);
    const entries = readdirSync(resolvedDir);
    const audioFiles = entries.filter(f => AUDIO_EXTENSIONS.includes(path.extname(f).toLowerCase()));
    if (audioFiles.length === 0) {
      res.status(400).json({ error: 'No audio files found in directory' });
      return;
    }

    const headers = ['#', 'Filename', 'Duration', 'Lyrics', 'Labeled', 'BPM', 'Key', 'Caption'];
    const data = audioFiles.map((filename, i) => {
      const audioPath = path.join(resolvedDir, filename);
      const duration = getAudioDuration(audioPath);
      const baseName = path.basename(filename, path.extname(filename));
      let lyrics = allInstrumental ? '[Instrumental]' : '';
      const lyricsPath = path.join(resolvedDir, `${baseName}.txt`);
      if (existsSync(lyricsPath)) {
        try { lyrics = readFileSync(lyricsPath, 'utf-8').trim().slice(0, 50) + '...'; } catch { /* ignore */ }
      }
      return [i + 1, filename, `${duration}s`, lyrics, '❌', '', '', ''];
    });

    res.json({
      status: `Found ${audioFiles.length} audio files (local scan)`,
      dataframe: { headers, data },
      sampleCount: audioFiles.length,
      audioDir: resolvedDir,
    });
  } catch (error) {
    console.error('[Training] Scan directory error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to scan directory' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/auto-label — Auto-label dataset samples (async via REST)
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/auto-label', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      skipMetas = false,
      formatLyrics = false,
      transcribeLyrics = false,
      onlyUnlabeled = false,
    } = req.body;

    // Start async auto-labeling task
    const startResult = await callAceStepAPI('POST', '/v1/dataset/auto_label_async', {
      skip_metas: skipMetas,
      format_lyrics: formatLyrics,
      transcribe_lyrics: transcribeLyrics,
      only_unlabeled: onlyUnlabeled,
    });

    if (!startResult.ok) {
      // Provide helpful error based on the failure reason
      const errMsg = startResult.error || '';
      if (errMsg.includes('Model not initialized') || errMsg.includes('500')) {
        res.status(501).json({
          error: 'Auto-labeling requires the DiT model and LLM to be initialized. Use the Model Configuration section above or the Gradio UI.',
          hint: 'Initialize the model first, then try again.',
        });
        return;
      }
      if (errMsg.includes('No dataset loaded') || errMsg.includes('400')) {
        res.status(400).json({ error: 'No dataset loaded. Please scan or load a dataset first.' });
        return;
      }
      res.status(500).json({ error: errMsg });
      return;
    }

    const taskId = startResult.data?.task_id;
    const total = startResult.data?.total || 0;

    if (!taskId || total === 0) {
      res.json({
        dataframe: null,
        status: startResult.data?.message || 'No samples to label',
      });
      return;
    }

    // Poll for completion (auto-labeling can take several minutes)
    const pollResult = await pollAceStepTask(`/v1/dataset/auto_label_status/${taskId}`, 3000, 600_000);

    if (pollResult.ok) {
      const resultSamples = pollResult.data?.result?.samples || [];
      res.json({
        dataframe: resultSamples.length > 0 ? toDataframe(resultSamples) : null,
        status: pollResult.data?.progress || pollResult.data?.result?.message || 'Auto-labeling complete',
      });
      return;
    }

    res.status(500).json({
      error: pollResult.error || 'Auto-labeling failed',
      status: pollResult.data?.progress || 'Failed',
    });
  } catch (error) {
    console.error('[Training] Auto-label error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Auto-label failed' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/init-model — Initialize model for training (via REST)
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/init-model', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      checkpoint,
      initLlm = false,
      lmModelPath = '',
    } = req.body;

    // Use REST /v1/init endpoint
    const apiResult = await callAceStepAPI('POST', '/v1/init', {
      model: checkpoint || undefined,
      init_llm: !!initLlm,
      lm_model_path: lmModelPath || undefined,
    }, AbortSignal.timeout(300_000));

    if (apiResult.ok) {
      res.json({
        status: apiResult.data?.message || apiResult.data?.status || 'Model initialized successfully',
        modelReady: true,
      });
      return;
    }

    // Provide helpful error
    const errMsg = apiResult.error || '';
    if (errMsg.includes('ECONNREFUSED') || apiResult.code === 0) {
      res.status(501).json({
        error: 'ACE-Step API server is not reachable.',
        hint: 'Start the ACE-Step API server (start_api_server.bat) and try again.',
        status: 'ACE-Step unreachable',
      });
      return;
    }
    res.json({
      status: errMsg || 'Initialization failed',
      modelReady: false,
    });
  } catch (error) {
    console.error('[Training] Init model error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Model init failed' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/training/checkpoints — List available model checkpoints
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/checkpoints', authMiddleware, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const aceStepDir = getAceStepDir();
    const checkpointDir = path.join(aceStepDir, 'checkpoints');
    if (!existsSync(checkpointDir)) {
      res.json({ checkpoints: [], configs: [] });
      return;
    }

    const entries = readdirSync(checkpointDir);
    const checkpoints = entries.filter(e => {
      const fullPath = path.join(checkpointDir, e);
      return statSync(fullPath).isDirectory();
    });
    const configDirs = entries.filter(e =>
      e.startsWith('acestep-v15') && statSync(path.join(checkpointDir, e)).isDirectory()
    );

    res.json({ checkpoints, configs: configDirs });
  } catch (error) {
    console.error('[Training] List checkpoints error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to list checkpoints' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/training/lora-checkpoints — List LoRA training checkpoints
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/lora-checkpoints', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const outputDir = (req.query.dir as string) || './lora_output';
    const aceStepDir = getAceStepDir();
    const resolvedDir = path.isAbsolute(outputDir) ? outputDir : path.resolve(aceStepDir, outputDir);

    if (!existsSync(resolvedDir)) {
      res.json({ checkpoints: [] });
      return;
    }

    const checkpoints: string[] = [];
    const checkpointsDir = path.join(resolvedDir, 'checkpoints');
    if (existsSync(checkpointsDir)) {
      const cpEntries = readdirSync(checkpointsDir);
      cpEntries.forEach(e => {
        if (statSync(path.join(checkpointsDir, e)).isDirectory()) {
          checkpoints.push(path.join(checkpointsDir, e));
        }
      });
    }
    const finalDir = path.join(resolvedDir, 'final');
    if (existsSync(finalDir)) {
      checkpoints.push(finalDir);
    }

    res.json({ checkpoints, outputDir: resolvedDir });
  } catch (error) {
    console.error('[Training] List LoRA checkpoints error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to list checkpoints' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/load-dataset — Load existing dataset JSON
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/load-dataset', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { datasetPath } = req.body;
    if (!datasetPath || typeof datasetPath !== 'string') {
      res.status(400).json({ error: 'datasetPath is required' });
      return;
    }
    if (datasetPath.includes('..')) {
      res.status(400).json({ error: 'Invalid path' });
      return;
    }

    const apiResult = await callAceStepAPI('POST', '/v1/dataset/load', {
      dataset_path: datasetPath,
    });

    if (apiResult.ok) {
      const data = apiResult.data;
      const samples = data?.samples || [];
      const firstSample = samples.length > 0 ? toTrainingSample(samples[0]) : {
        audio: null, filename: '', caption: '', genre: '', promptOverride: 'Use Global Ratio',
        lyrics: '[Instrumental]', bpm: null, key: '', timeSignature: '', duration: 0,
        language: 'instrumental', instrumental: true, rawLyrics: '',
      };

      res.json({
        status: data?.message || `Loaded ${samples.length} samples`,
        dataframe: toDataframe(samples),
        sampleCount: data?.num_samples || samples.length,
        sample: firstSample,
        settings: toDatasetSettings(data),
      });
      return;
    }

    res.status(500).json({ error: apiResult.error || 'Failed to load dataset' });
  } catch (error) {
    console.error('[Training] Load dataset error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load dataset' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/training/sample-preview — Get a specific sample by index
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/sample-preview', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const idx = parseInt(req.query.idx as string) || 0;

    const apiResult = await callAceStepAPI('GET', `/v1/dataset/sample/${idx}`);

    if (apiResult.ok) {
      res.json(toTrainingSample(apiResult.data));
      return;
    }

    // Fallback: try to read from local dataset JSON
    const errMsg = apiResult.error || '';
    if (errMsg.includes('No dataset loaded') || errMsg.includes('400') || errMsg.includes('404')) {
      res.status(404).json({ error: `Sample ${idx} not found. Load a dataset first.` });
      return;
    }

    res.status(500).json({ error: apiResult.error || 'Failed to get sample preview' });
  } catch (error) {
    console.error('[Training] Sample preview error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to get sample preview' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/save-sample — Update a sample's metadata
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/save-sample', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { sampleIdx, caption, genre, promptOverride, lyrics, bpm, key, timeSignature, language, instrumental } = req.body;

    const apiResult = await callAceStepAPI('PUT', `/v1/dataset/sample/${sampleIdx ?? 0}`, {
      sample_idx: sampleIdx ?? 0,
      caption: caption ?? '',
      genre: genre ?? '',
      prompt_override: promptOverride ?? null,
      lyrics: lyrics ?? '',
      bpm: bpm ?? null,
      keyscale: key ?? '',
      timesignature: timeSignature ?? '',
      language: language ?? 'unknown',
      is_instrumental: instrumental ?? true,
    });

    if (apiResult.ok) {
      // Fetch updated samples list for the dataframe
      const samplesResult = await callAceStepAPI('GET', '/v1/dataset/samples');
      const samples = samplesResult.ok ? (samplesResult.data?.samples || []) : [];

      res.json({
        dataframe: samples.length > 0 ? toDataframe(samples) : null,
        status: apiResult.data?.message || '✅ Sample saved',
      });
      return;
    }

    res.status(500).json({ error: apiResult.error || 'Failed to save sample' });
  } catch (error) {
    console.error('[Training] Save sample error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to save sample edit' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/update-settings — Update dataset settings (local only)
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/update-settings', authMiddleware, (_req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true });
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/save-dataset — Save dataset to JSON
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/save-dataset', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { savePath, datasetName, customTag, tagPosition, allInstrumental, genreRatio } = req.body;
    const resolvedPath = (savePath ?? `./datasets/${datasetName ?? 'my_lora_dataset'}.json`).trim();

    const body: Record<string, unknown> = {
      save_path: resolvedPath,
      dataset_name: datasetName ?? 'my_lora_dataset',
    };
    if (customTag !== undefined) body.custom_tag = customTag;
    if (tagPosition !== undefined) body.tag_position = tagPosition;
    if (allInstrumental !== undefined) body.all_instrumental = allInstrumental;
    if (genreRatio !== undefined) body.genre_ratio = genreRatio;

    const apiResult = await callAceStepAPI('POST', '/v1/dataset/save', body, AbortSignal.timeout(30_000));

    if (apiResult.ok) {
      res.json({
        status: apiResult.data?.message || '✅ Dataset saved',
        path: apiResult.data?.save_path || resolvedPath,
      });
      return;
    }

    res.status(500).json({ error: apiResult.error || 'Failed to save dataset' });
  } catch (error) {
    console.error('[Training] Save dataset error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to save dataset' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/load-tensors — Load preprocessed tensor info
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/load-tensors', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { tensorDir } = req.body;

    const apiResult = await callAceStepAPI('POST', '/v1/training/load_tensor_info', {
      tensor_dir: tensorDir ?? './datasets/preprocessed_tensors',
    });

    if (apiResult.ok) {
      res.json({ status: apiResult.data?.message || `Loaded ${apiResult.data?.num_samples || 0} tensors` });
      return;
    }

    res.status(500).json({ error: apiResult.error || 'Failed to load tensor info' });
  } catch (error) {
    console.error('[Training] Load tensors error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to load training dataset' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/start — Start LoRA training (via REST, async)
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/start', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      tensorDir, rank, alpha, dropout, learningRate,
      epochs, batchSize, gradientAccumulation, saveEvery,
      shift, seed, outputDir,
    } = req.body;

    const apiResult = await callAceStepAPI('POST', '/v1/training/start', {
      tensor_dir: tensorDir ?? './datasets/preprocessed_tensors',
      lora_rank: rank ?? 64,
      lora_alpha: alpha ?? 128,
      lora_dropout: dropout ?? 0.1,
      learning_rate: learningRate ?? 0.0003,
      train_epochs: epochs ?? 1000,
      train_batch_size: batchSize ?? 1,
      gradient_accumulation: gradientAccumulation ?? 1,
      save_every_n_epochs: saveEvery ?? 200,
      training_shift: shift ?? 3.0,
      training_seed: seed ?? 42,
      lora_output_dir: outputDir ?? './lora_output',
    });

    if (apiResult.ok) {
      res.json({
        progress: '✅ Training started. Use the ACE-Step API or TensorBoard to monitor progress.',
        log: apiResult.data?.message || 'Training started successfully',
        metrics: null,
      });
      return;
    }

    const errMsg = apiResult.error || '';
    if (errMsg.includes('Model not initialized')) {
      res.status(400).json({ error: 'Model must be initialized before training. Use the Model Configuration section above.' });
      return;
    }
    if (errMsg.includes('Training already in progress')) {
      res.status(400).json({ error: 'Training is already in progress. Stop the current training first.' });
      return;
    }

    res.status(500).json({ error: errMsg || 'Failed to start training' });
  } catch (error) {
    console.error('[Training] Start training error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to start training' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/stop — Stop current training
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/stop', authMiddleware, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const apiResult = await callAceStepAPI('POST', '/v1/training/stop');

    if (apiResult.ok) {
      res.json({ status: apiResult.data?.message || 'Training stopped' });
      return;
    }

    res.json({ status: apiResult.error || 'No training in progress' });
  } catch (error) {
    console.error('[Training] Stop training error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to stop training' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/export — Export trained LoRA weights
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/export', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { exportPath, loraOutputDir } = req.body;

    const apiResult = await callAceStepAPI('POST', '/v1/training/export', {
      export_path: exportPath ?? './lora_output/final_lora',
      lora_output_dir: loraOutputDir ?? './lora_output',
    });

    if (apiResult.ok) {
      res.json({ status: apiResult.data?.message || '✅ LoRA exported successfully' });
      return;
    }

    const errMsg = apiResult.error || '';
    if (errMsg.includes('No trained model found')) {
      res.status(404).json({ error: 'No trained model found. Run training first.' });
      return;
    }

    res.status(500).json({ error: errMsg || 'Failed to export LoRA' });
  } catch (error) {
    console.error('[Training] Export LoRA error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to export LoRA' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/training/import-dataset — Import train/test split
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/import-dataset', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { datasetType } = req.body;
    const scanDir = datasetType === 'test' ? './datasets/test' : './datasets/train';
    const aceStepDir = getAceStepDir();
    const resolvedDir = path.isAbsolute(scanDir) ? scanDir : path.resolve(aceStepDir, scanDir);

    if (!existsSync(resolvedDir)) {
      res.json({ status: `Directory not found: ${scanDir}. Place ${datasetType || 'train'} audio files in that directory first.` });
      return;
    }

    const apiResult = await callAceStepAPI('POST', '/v1/dataset/scan', {
      audio_dir: resolvedDir,
      dataset_name: `${datasetType || 'train'}_dataset`,
    });

    if (apiResult.ok) {
      res.json({ status: apiResult.data?.message || `Imported ${apiResult.data?.num_samples || 0} samples` });
      return;
    }

    res.json({ status: `Import attempted: ${apiResult.error || 'Unknown error'}` });
  } catch (error) {
    console.error('[Training] Import dataset error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to import dataset' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/training/status — Poll training status (new endpoint)
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/status', authMiddleware, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const apiResult = await callAceStepAPI('GET', '/v1/training/status');

    if (apiResult.ok) {
      const d = apiResult.data;
      res.json({
        isTraining: d?.is_training || false,
        currentStep: d?.current_step || 0,
        currentLoss: d?.current_loss,
        status: d?.status || 'Idle',
        trainingLog: d?.training_log || '',
        lossHistory: d?.loss_history || [],
        currentEpoch: d?.current_epoch || 0,
        stepsPerSecond: d?.steps_per_second || 0,
        estimatedTimeRemaining: d?.estimated_time_remaining || 0,
        tensorboardUrl: d?.tensorboard_url || null,
        error: d?.error || null,
      });
      return;
    }

    res.json({ isTraining: false, status: 'ACE-Step unreachable', error: apiResult.error });
  } catch (error) {
    console.error('[Training] Status error:', error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to get training status' });
  }
});

export default router;
