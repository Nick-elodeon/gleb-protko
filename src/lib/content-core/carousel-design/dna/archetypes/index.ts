import type { Frame } from '../frame';
import type { Archetype } from '../types';
import { archWindow } from './arch-window';
import { cardFloat } from './card-float';
import { centerAxis } from './center-axis';
import { giantNumeral } from './giant-numeral';
import { stickerCollage } from './sticker-collage';
import { masthead } from './masthead';
import { splitField } from './split-field';
import { posterStack } from './poster-stack';
import { framePrint } from './frame-print';
import { diagonalBand } from './diagonal-band';
import { ledger } from './ledger';
import { halftoneHero } from './halftone-hero';

export const ARCHETYPE_BUILDERS: Record<Archetype, (f: Frame) => void> = {
  'poster-stack': posterStack,
  masthead, 'split-field': splitField, 'arch-window': archWindow, 'giant-numeral': giantNumeral, 'card-float': cardFloat,
  'center-axis': centerAxis, 'sticker-collage': stickerCollage, 'frame-print': framePrint, 'diagonal-band': diagonalBand, ledger, 'halftone-hero': halftoneHero,
};
