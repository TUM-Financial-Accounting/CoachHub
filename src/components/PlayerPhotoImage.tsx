import { PlayerPhoto } from '../types/models';

export const CENTER_PHOTO_POSITION = 50;

export function PlayerPhotoImage({ photo, alt = '' }: { photo: PlayerPhoto; alt?: string }) {
  const x = photo.imagePositionX ?? CENTER_PHOTO_POSITION;
  const y = photo.imagePositionY ?? CENTER_PHOTO_POSITION;

  return (
    <img
      src={photo.imageUrl}
      alt={alt}
      className="w-full h-full object-cover"
      style={{ objectPosition: `${x}% ${y}%` }}
    />
  );
}
