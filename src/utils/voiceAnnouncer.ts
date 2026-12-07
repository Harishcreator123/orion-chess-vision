import type { Color } from 'chess.js';
import type { GameVariant } from '../engine/racingKingsRules';

export interface VoiceFormatOptions {
  variant?: GameVariant;
}

export interface VoiceAnnounceOptions extends VoiceFormatOptions {
  turn?: Color;
  userColor?: Color;
}

const PIECE_WORDS: Record<string, string> = {
  K: 'King',
  Q: 'Queen',
  R: 'Rook',
  B: 'Bishop',
  N: 'Knight',
};

const PREFERRED_VOICE_PATTERNS: ReadonlyArray<(v: SpeechSynthesisVoice) => boolean> = [
  (v) => /google uk english male/i.test(v.name),
  (v) =>
    /(microsoft george|microsoft ryan|\bdaniel\b|\barthur\b)/i.test(v.name) &&
    (v.lang.toLowerCase().startsWith('en-gb') || /uk english/i.test(v.name)),
  (v) => /\bmale\b/i.test(v.name) && v.lang.toLowerCase().startsWith('en-gb'),
  (v) => v.lang.toLowerCase().startsWith('en-gb') || /uk english/i.test(v.name),
  (v) => /^en/i.test(v.lang),
];

let audioUnlocked = false;
let voicesHookAttached = false;

function getSpeechSynthesis(): SpeechSynthesis | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return null;
  }
  return window.speechSynthesis;
}

function formatSquareSpoken(square: string): string {
  if (square.length !== 2) return square.toUpperCase();
  return `${square[0].toUpperCase()} ${square[1]}`;
}

/**
 * Formats a SAN chess move into a crisp, commanding spoken phrase.
 * Examples:
 * - "Ke3" -> "King to E 3"
 * - "Nxf3" -> "Knight takes F 3"
 * - "Ra7" -> "Rook to A 7"
 * - "Kh8" -> "King to H 8, Finish!"
 * - "O-O" -> "Castle kingside"
 */
export function formatChessMoveForSpeech(
  san: string,
  options?: VoiceFormatOptions
): string {
  const variant = options?.variant ?? 'racing_kings';
  const raw = san.trim();
  if (!raw) return '';

  const isCheckmate = raw.includes('#');
  const isCheck = !isCheckmate && raw.includes('+');
  const cleaned = raw.replace(/[+#!?]+$/g, '');

  if (cleaned === 'O-O' || cleaned === '0-0') {
    const suffix = isCheckmate ? ', Checkmate!' : isCheck ? ', Check!' : '';
    return `Castle kingside${suffix}`;
  }
  if (cleaned === 'O-O-O' || cleaned === '0-0-0') {
    const suffix = isCheckmate ? ', Checkmate!' : isCheck ? ', Check!' : '';
    return `Castle queenside${suffix}`;
  }

  let promoSuffix = '';
  let core = cleaned;
  const promoIdx = cleaned.indexOf('=');
  if (promoIdx !== -1) {
    const promoChar = cleaned.slice(promoIdx + 1).toUpperCase();
    const promoWord = PIECE_WORDS[promoChar];
    if (promoWord) {
      promoSuffix = `, promote to ${promoWord}`;
    }
    core = cleaned.slice(0, promoIdx);
  }

  // Piece move: e.g. Ke3, Nxf3, Nbd2, R1e3, Qh4xe1
  const pieceMatch = core.match(/^([KQRBN])([a-h]?[1-8]?)(x?)([a-h][1-8])$/);
  if (pieceMatch) {
    const [, pieceChar, disambig, captureFlag, targetSq] = pieceMatch;
    const pieceWord = PIECE_WORDS[pieceChar] ?? 'Piece';
    const disambigText = disambig ? ` ${disambig.toUpperCase()}` : '';
    const verb = captureFlag === 'x' ? 'takes' : 'to';
    const spokenTarget = formatSquareSpoken(targetSq);

    const isRacingKingsFinish =
      variant === 'racing_kings' && pieceChar === 'K' && targetSq[1] === '8';
    const statusSuffix = isRacingKingsFinish
      ? ', Finish!'
      : isCheckmate
        ? ', Checkmate!'
        : isCheck
          ? ', Check!'
          : '';

    return `${pieceWord}${disambigText} ${verb} ${spokenTarget}${promoSuffix}${statusSuffix}`;
  }

  // Pawn move: e.g. e4, exd5, e8=Q
  const pawnMatch = core.match(/^([a-h]?)(x?)([a-h][1-8])$/);
  if (pawnMatch) {
    const [, , captureFlag, targetSq] = pawnMatch;
    const verb = captureFlag === 'x' ? 'takes' : 'to';
    const spokenTarget = formatSquareSpoken(targetSq);
    const statusSuffix = isCheckmate ? ', Checkmate!' : isCheck ? ', Check!' : '';
    return `Pawn ${verb} ${spokenTarget}${promoSuffix}${statusSuffix}`;
  }

  return cleaned;
}

export function selectCommandingVoice(
  voices?: SpeechSynthesisVoice[]
): SpeechSynthesisVoice | null {
  const available =
    voices ?? getSpeechSynthesis()?.getVoices() ?? [];
  if (available.length === 0) return null;

  for (const matcher of PREFERRED_VOICE_PATTERNS) {
    const found = available.find(matcher);
    if (found) return found;
  }
  return available[0] ?? null;
}

function attachVoicesListener(synth: SpeechSynthesis): void {
  if (voicesHookAttached) return;
  voicesHookAttached = true;
  try {
    if (typeof synth.addEventListener === 'function') {
      synth.addEventListener('voiceschanged', () => {
        // Accessing getVoices refreshes internal voice list
        synth.getVoices();
      });
    }
  } catch {
    // ignore in restricted environments
  }
}

/**
 * Unlocks browser SpeechSynthesis audio on the first user click/interaction.
 */
export function unlockVoiceAudio(): void {
  if (audioUnlocked) return;
  const synth = getSpeechSynthesis();
  if (!synth) return;
  attachVoicesListener(synth);
  synth.getVoices();

  try {
    if (synth.paused) {
      synth.resume();
    }
    audioUnlocked = true;
    if (!synth.speaking && typeof SpeechSynthesisUtterance !== 'undefined') {
      const primer = new SpeechSynthesisUtterance('');
      primer.volume = 0;
      synth.speak(primer);
    }
  } catch {
    audioUnlocked = true;
  }
}

/**
 * Cancels any pending or active speech immediately so 3+2 blitz calls never queue or overlap.
 */
export function cancelVoiceAnnouncement(): void {
  const synth = getSpeechSynthesis();
  if (!synth) return;
  try {
    synth.cancel();
  } catch {
    // ignore
  }
}

/**
 * Speaks a chess move command in a bold, high-clarity commanding voice.
 * Strictly aborts if turn !== userColor so opponent moves are never spoken.
 */
export function announceChessMove(
  san: string,
  options?: VoiceAnnounceOptions
): string | null {
  if (
    options?.turn !== undefined &&
    options?.userColor !== undefined &&
    options.turn !== options.userColor
  ) {
    cancelVoiceAnnouncement();
    return null;
  }

  const spoken = formatChessMoveForSpeech(san, options);
  if (!spoken) return null;

  const synth = getSpeechSynthesis();
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
    return spoken;
  }

  attachVoicesListener(synth);

  try {
    synth.cancel();
    if (synth.paused) {
      synth.resume();
    }

    const utterance = new SpeechSynthesisUtterance(spoken);
    const chosenVoice = selectCommandingVoice(synth.getVoices());
    if (chosenVoice) {
      utterance.voice = chosenVoice;
    }
    utterance.lang = 'en-GB';

    utterance.volume = 1.0;
    utterance.pitch = 0.90;
    utterance.rate = 1.06;

    synth.speak(utterance);
    audioUnlocked = true;
  } catch {
    // Ignore browser speech synthesis failures
  }

  return spoken;
}
