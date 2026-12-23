// Pixel Day–Night Toggle · supplied component adapted for AIROOM R1
// Source https://x.com/kaolti/status/2119151022014894260
import type { MotionOptions, MotionController } from "./motion-runtime";
export type PixelToggleOptions = MotionOptions & { checked?: boolean; sound?: boolean; onCheckedChange?: (checked: boolean) => void };
export function mountPixelToggle(target: HTMLElement, options?: PixelToggleOptions): Omit<MotionController, "update"> & { update(options: PixelToggleOptions): void };
