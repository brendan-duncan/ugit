import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatBytes } from '../utils/lfs';
import { mediaType } from '../utils/media';
import type { LoadedSide } from './MediaPreview';

// Decoded audio is far bigger than the file, so long recordings get no waveform.
const MAX_WAVEFORM_SECONDS = 20 * 60;
// Plenty to draw from, and both versions end up at the same rate to compare.
const SAMPLE_RATE = 22050;
const HEIGHT = 80;
// Differences below this, out of 1, are inaudible or a side effect of encoding.
const DIFFERENCE_THRESHOLD = 0.02;

interface TrackProps {
  side: LoadedSide;
  samples: Float32Array | null;
  // The other version, when there's one to compare with.
  other: Float32Array | null;
  // Samples across the full width, the same for both versions.
  span: number;
}

/** One version: its waveform, over a normal player. */
function AudioTrack({ side, samples, other, span }: TrackProps): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState<boolean>(false);

  useEffect(() => {
    const blob = new Blob([side.bytes as Uint8Array<ArrayBuffer>], { type: mediaType(side.path)?.mime });
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    setFailed(false);
    return () => URL.revokeObjectURL(objectUrl);
  }, [side.bytes, side.path]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !samples)
      return;

    const draw = () => {
      const width = canvas.clientWidth;
      if (!width)
        return;
      const scale = window.devicePixelRatio;
      canvas.width = width * scale;
      canvas.height = HEIGHT * scale;
      const context = canvas.getContext('2d');
      context.scale(scale, scale);
      const theme = getComputedStyle(canvas);
      const color = theme.getPropertyValue('--accent-color');
      const changedColor = theme.getPropertyValue('--warning-color');

      const perPixel = span / width;
      for (let x = 0; x < width; x++) {
        const start = Math.floor(x * perPixel);
        const end = Math.min(samples.length, Math.max(start + 1, Math.floor((x + 1) * perPixel)));
        if (start >= samples.length)
          break;
        let min = 0;
        let max = 0;
        let changed = false;
        for (let i = start; i < end; i++) {
          const value = samples[i];
          if (value < min) min = value;
          if (value > max) max = value;
          if (other && Math.abs(value - (other[i] ?? 0)) > DIFFERENCE_THRESHOLD)
            changed = true;
        }
        context.fillStyle = changed ? changedColor : color;
        const top = (1 - max) * HEIGHT / 2;
        context.fillRect(x, top, 1, Math.max(1, (max - min) * HEIGHT / 2));
      }
    };

    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [samples, other, span]);

  const duration = span / SAMPLE_RATE;

  // Follow playback every frame; the element's own time events are too coarse.
  const followPlayback = () => {
    const audio = audioRef.current;
    if (!audio)
      return;
    if (playheadRef.current)
      playheadRef.current.style.left = `${Math.min(100, audio.currentTime / duration * 100)}%`;
    if (!audio.paused)
      requestAnimationFrame(followPlayback);
  };

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const audio = audioRef.current;
    const rect = e.currentTarget.getBoundingClientRect();
    if (audio?.duration)
      audio.currentTime = Math.min(audio.duration, (e.clientX - rect.left) / rect.width * duration);
  };

  return (
    <div>
      <div className="media-preview-label">
        <span>{side.label}</span>
        <span className="media-preview-size">{formatBytes(side.bytes.length)}</span>
      </div>
      {samples && (
        <div className="audio-view-waveform" onClick={seek} title="Click to play from here">
          <canvas ref={canvasRef} style={{ height: HEIGHT }} />
          <div className="audio-view-playhead" ref={playheadRef} />
        </div>
      )}
      <div className="media-preview-content">
        {failed && <div className="media-preview-message">This file can't be played. It may be damaged or use an unsupported codec.</div>}
        {url && !failed && (
          <audio
            ref={audioRef}
            controls
            src={url}
            onError={() => setFailed(true)}
            onPlay={followPlayback}
            onSeeked={followPlayback}
          />
        )}
      </div>
    </div>
  );
}

/** Seconds a file plays for, or NaN if the browser can't tell. */
function readDuration(side: LoadedSide): Promise<number> {
  return new Promise(resolve => {
    const url = URL.createObjectURL(new Blob([side.bytes as Uint8Array<ArrayBuffer>], { type: mediaType(side.path)?.mime }));
    const audio = new Audio();
    const finish = (duration: number) => {
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    audio.onloadedmetadata = () => finish(audio.duration);
    audio.onerror = () => finish(NaN);
    audio.preload = 'metadata';
    audio.src = url;
  });
}

/** Decode to one channel, or null for a file that's too long or can't be decoded. */
async function decode(side: LoadedSide): Promise<Float32Array | null> {
  const seconds = await readDuration(side);
  if (!(seconds <= MAX_WAVEFORM_SECONDS))
    return null;
  try {
    const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
    // Copied because decoding takes the buffer away from its owner.
    const audio = await context.decodeAudioData(new Uint8Array(side.bytes).buffer);
    const mixed = audio.getChannelData(0).slice();
    for (let channel = 1; channel < audio.numberOfChannels; channel++) {
      const data = audio.getChannelData(channel);
      for (let i = 0; i < mixed.length; i++)
        mixed[i] += data[i];
    }
    for (let i = 0; i < mixed.length; i++)
      mixed[i] /= audio.numberOfChannels;
    return mixed;
  } catch {
    return null;
  }
}

/**
 * Players with waveforms. Versions are drawn to the same time scale, and where
 * one's samples differ from the other's is drawn in another color.
 */
function AudioView({ sides }: { sides: LoadedSide[] }): React.ReactElement {
  const [decoded, setDecoded] = useState<{ sides: LoadedSide[]; samples: (Float32Array | null)[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all(sides.map(decode)).then(samples => {
      if (!cancelled)
        setDecoded({ sides, samples });
    });
    return () => { cancelled = true; };
  }, [sides]);

  const samples = decoded?.sides === sides ? decoded.samples : sides.map((): null => null);
  const span = useMemo(() => Math.max(1, ...samples.map(s => s?.length || 0)), [decoded, sides]);
  const comparable = samples.length === 2 && samples.every(Boolean);

  return (
    <div className="audio-view">
      {sides.map((side, i) => (
        <AudioTrack
          key={side.label}
          side={side}
          samples={samples[i]}
          other={comparable ? samples[1 - i] : null}
          span={span}
        />
      ))}
      {comparable && <div className="media-preview-message"><span className="audio-view-key" /> differs from the other version</div>}
    </div>
  );
}

export default AudioView;
