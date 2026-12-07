import {
  RacingKingsSearcher,
  type RacingKingsSearchOptions,
} from './racingKingsEngine';

const searcher = new RacingKingsSearcher();

self.onmessage = (ev: MessageEvent) => {
  const data = ev.data as {
    type: string;
    id: number;
    fen: string;
    options: RacingKingsSearchOptions;
  };

  if (!data || data.type !== 'analyze') return;

  try {
    const output = searcher.search(data.fen, data.options);
    self.postMessage({
      type: 'result',
      id: data.id,
      output,
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      id: data.id,
      error: err instanceof Error ? err.message : 'Racing Kings worker error',
    });
  }
};
