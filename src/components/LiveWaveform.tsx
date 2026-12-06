import { useEffect, useRef } from 'react';

interface LiveWaveformProps {
  analyser: AnalyserNode | null;
  isRecording: boolean;
  isPaused: boolean;
}

export function LiveWaveform({ analyser, isRecording, isPaused }: LiveWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const barCount = 44;
    const dataArray = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;

    const render = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const targetWidth = Math.max(1, Math.floor(rect.width * dpr));
      const targetHeight = Math.max(1, Math.floor(rect.height * dpr));

      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
        canvas.width = targetWidth;
        canvas.height = targetHeight;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      const width = rect.width;
      const height = rect.height;
      const centerY = height / 2;

      ctx.clearRect(0, 0, width, height);

      // Subtle center rule
      ctx.strokeStyle = '#E5DFD3';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, centerY);
      ctx.lineTo(width, centerY);
      ctx.stroke();

      const slotWidth = width / barCount;
      const barWidth = Math.max(2, Math.min(3.5, slotWidth * 0.48));

      if (isRecording && !isPaused && analyser && dataArray) {
        analyser.getByteFrequencyData(dataArray);
        ctx.fillStyle = '#C73E2C';

        const usableBins = Math.min(dataArray.length, 96);
        for (let i = 0; i < barCount; i++) {
          const binIndex = Math.floor((i / barCount) * usableBins);
          const magnitude = dataArray[binIndex] / 255;
          const shaped = Math.pow(magnitude, 0.85);
          const barHeight = Math.max(4, shaped * (height - 12));
          const x = i * slotWidth + (slotWidth - barWidth) / 2;
          const y = centerY - barHeight / 2;

          ctx.beginPath();
          ctx.roundRect(x, y, barWidth, barHeight, 2);
          ctx.fill();
        }
        ctx.restore();
        rafId = requestAnimationFrame(render);
      } else {
        // Calm idle or paused resting hairline bars
        ctx.fillStyle = isPaused ? '#9A5512' : '#CFC7B8';
        for (let i = 0; i < barCount; i++) {
          const barHeight = isPaused ? 6 : 3;
          const x = i * slotWidth + (slotWidth - barWidth) / 2;
          const y = centerY - barHeight / 2;
          ctx.beginPath();
          ctx.roundRect(x, y, barWidth, barHeight, 2);
          ctx.fill();
        }
        ctx.restore();
      }
    };

    render();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [analyser, isRecording, isPaused]);

  return (
    <canvas
      ref={canvasRef}
      aria-label={isRecording ? (isPaused ? 'Recording paused' : 'Live microphone waveform') : 'Microphone idle'}
      className="w-full h-16 block"
    />
  );
}
