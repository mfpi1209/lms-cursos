/**
 * Pipeline de vídeo dirigido (planos -> clipes -> montagem). Exposto em
 * `@lms/media/compose` (subcaminho) para que o app web não carregue satori/resvg.
 */
export * from './ffmpeg';
export * from './slides';
export * from './audio';
export * from './compose';
export * from './captions';
export * from './layout';
export * from './place';
export * from './bumper';
export * from './watermark';
export * from './panel';
export * from './zones';
export * from './loudness';
export * from './pose';
export * from './join';
export * from './raster';
export * from './screen';
export * from './screen-mock';
export * from './screen-mock-schedule';
export * from './zone-panel';
export * from './storyboard';
export * from './mind-map';
export * from './podcast-audio';
export * from './podcast-video';
