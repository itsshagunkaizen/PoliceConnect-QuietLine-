const { execFile } = require('child_process');
const path = require('path');
const { promisify } = require('util');

const localStorage = require('../storage/local-storage');

const execFileAsync = promisify(execFile);

class AttachmentScanner {
  constructor() {
    this.mode = String(
      process.env.ATTACHMENT_SCANNER || 'disabled'
    ).toLowerCase();

    this.clamScanPath =
      process.env.CLAMSCAN_PATH ||
      'C:\\Program Files\\ClamAV\\clamscan.exe';

    this.clamDatabase =
      process.env.CLAMAV_DATABASE ||
      path.join(
        process.env.USERPROFILE || '',
        'ClamAV',
        'data'
      );
  }

  async scan({ storageKey }) {
    if (!storageKey) {
      throw new Error('Attachment storage key is required.');
    }

    if (this.mode === 'disabled') {
      return {
        status: 'PENDING',
        reason: 'No malware scanner is configured.'
      };
    }

    if (this.mode !== 'clamav') {
      throw new Error(
        `Unsupported attachment scanner mode: ${this.mode}`
      );
    }

    const filePath =
      localStorage.resolveStoragePath(storageKey);

    try {
      const result = await execFileAsync(
        this.clamScanPath,
        [
          '--database',
          this.clamDatabase,
          '--no-summary',
          filePath
        ],
        {
          windowsHide: true,
          timeout: 60_000,
          maxBuffer: 1024 * 1024
        }
      );

      // execFile resolves when ClamAV exits with code 0.
      // ClamAV output ending in "OK" means the file is clean.
      const output = String(result.stdout || '').trim();

      if (output.endsWith(': OK')) {
        return {
          status: 'CLEAN',
          reason: 'ClamAV found no threats.'
        };
      }

      return {
        status: 'ERROR',
        reason: 'ClamAV returned an unexpected scan result.'
      };
    } catch (error) {
      // ClamAV exit code 1 means a threat was detected.
      if (error.code === 1) {
        return {
          status: 'INFECTED',
          reason:
            String(error.stdout || '').trim() ||
            'ClamAV detected a malicious file.'
        };
      }

      throw new Error(
        String(
          error.stderr ||
          error.message ||
          'ClamAV scan failed.'
        )
      );
    }
  }
}

module.exports = new AttachmentScanner();