export const SCORE_EVENT = 'agent-behavior:score';
export const BREACH_EVENT = 'agent-behavior:breach';

export interface BotSignal {
  /** 0..1 sub-score for this signal */
  score: number;
  /** evidence weight of this signal in the saturating score sum */
  weight: number;
  /** number of samples behind this signal in the current window */
  samples: number;
  /** 0..1 evidence-strength ramp (fewer samples -> less confidence) */
  saturation?: number;
}

export interface BotScoreDetails {
  /** 0 = no evidence of automation this window, 1 = strongest evidence */
  score: number;
  threshold: number;
  breached: boolean;
  eventCount: number;
  signals: Record<string, BotSignal>;
  at: number;
}

export interface BotDetectorOptions {
  /** Breach at or above this score. Default 0.75 */
  threshold?: number;
  /** Emission period in ms; the scoring window resets each emission. Default 5000 */
  intervalMs?: number;
  /** Called on every emission, including score 0 when a window had no events */
  onScore?: (score: number, details: BotScoreDetails) => void;
  /** Called once per window when the score first reaches the threshold */
  onBreach?: (score: number, details: BotScoreDetails) => void;
  /** EventTarget to listen on. Default: window (globalThis) */
  target?: EventTarget;
  /** Clock injection, mainly for tests */
  now?: () => number;
  /** Start listening immediately. Default true */
  autoStart?: boolean;
}

export interface BotDetector {
  start(): BotDetector;
  stop(): BotDetector;
  destroy(): BotDetector;
  reset(): BotDetector;
  /** Emit current window score now (also the interval tick), then reset */
  flush(): BotScoreDetails;
  emitNow(): BotScoreDetails;
  /** Live score for the current, not-yet-emitted window */
  getScore(): number;
  getDetails(): BotScoreDetails;
  readonly isRunning: boolean;
}

export function createBotDetector(options?: BotDetectorOptions): BotDetector;
export default createBotDetector;
