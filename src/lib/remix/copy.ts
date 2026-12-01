import type { ChipCode, DifferenceChip, Recipe } from './variants';

/** Russian texts of «Ремикс» (the video section of the panel is in Russian, like «Ролик из материалов»). */
export const REMIX_VARIANT: Record<Recipe, { name: string; text: string }> = {
  A: { name: 'Петля', text: '7–9 секунд из самого сильного момента, звук мягко замыкается для повтора.' },
  B: { name: 'Результат вперёд', text: 'Сначала итог, потом как к нему пришли. 12–20 секунд.' },
  C: { name: 'История', text: 'Около 30 секунд по порядку, с титрами.' },
};

export const REMIX_STAGE: Record<string, string> = {
  queued: 'В очереди',
  prepare: 'Читаю видео',
  analyze: 'Ищу сильные моменты',
  speech: 'Расшифровываю речь',
  plan: 'Планирую версии',
  render: 'Монтирую',
  save: 'Создаю проекты',
  done: 'Готово',
};

const CHIP: Record<ChipCode, (v?: string | number) => string> = {
  length: v => `${v} с`, order: () => 'другой порядок', hook: () => 'крючок из речи', captions: () => 'титры', loop: () => 'петля',
  start: v => `старт ${String(v).replace('.', ',')} с`, pauses: v => `паузы −${String(v).replace('.', ',')} с`,
};
export const chipText = (c: DifferenceChip) => CHIP[c.code]?.(c.value) ?? c.code;

export const REMIX_ERROR: Record<string, string> = {
  REMIX_TOO_SHORT: 'Видео короче 8 секунд: из него не собрать разные версии.',
  REMIX_TOO_LONG: 'Видео длиннее 10 минут. Выберите видео короче.',
  REMIX_NO_VIDEO: 'В файле нет видео.',
  REMIX_SOURCE_GONE: 'Исходное видео удалено из материалов.',
  REMIX_NOT_DIVERSE: 'Из этого видео не получилось собрать достаточно разные версии. Нужно видео с несколькими сценами или с речью.',
  REMIX_RENDER_FAILED: 'Не удалось смонтировать версию. Запустите ещё раз; если повторится, выберите другое видео.',
  REMIX_INTERRUPTED: 'Сборка прервалась (сервер перезапускался). Запустите ещё раз.',
  INTERNAL_ERROR: 'Что-то пошло не так. Попробуйте ещё раз через минуту.',
};
export const errorText = (code: string | null | undefined) => (code ? REMIX_ERROR[code] ?? REMIX_ERROR.INTERNAL_ERROR : '');
