/**
 * capture-lineup — photographs moved and sized to sit under the book's guides, on their own at import and by hand after.
 *
 * Nothing here turns or bends a photograph. What is stored is where the book lies in it (`photo.lies`); the guides reach
 * the page through that, and the editor draws the photograph so that the guides stand still. See shared/lineup.ts.
 */
import type { CaptureLie, CaptureLinesFrom, CapturePhoto, CaptureQuad, CaptureRecipe } from '@owen/foundry-core/shared/types';
import { carryQuad, carrySplit, foundLie, fromOf, guidesFrom } from '@owen/foundry-core/shared/lineup';
import { isWholeFrameTurned } from '@owen/foundry-core/shared/capture';
import { orderFor } from './capture-outcomes';
import { dressed, isComplete, linesFor, parityOf, standings, wearing } from './capture-geometry';
import type { CaptureService } from './capture.service';

/** The lying the book's lines were drawn over, for the side of the book this photograph is on. */
export function linesFrom(recipe: CaptureRecipe, photoId: string): CaptureLinesFrom | null {
  return linesFor(recipe.book, parityOf(recipe, photoId))?.from ?? null;
}

/** Every photograph under one set of guides, made new; or null where too few show the same book. Finalized and hand-set pages keep their points. */
export function linedUp(recipe: CaptureRecipe): CaptureRecipe | null {
  const book = guidesFrom(recipe.photos);
  if (book === null) return null;
  const placed: CaptureRecipe = { ...recipe, book, photos: recipe.photos.map((photo) => laid(photo, book.from)) };
  const { photos } = dressed(placed, () => ({ wear: (one) => wearing(one, book) }));
  return { ...placed, photos, order: orderFor(photos, recipe.order) };
}

/** A photograph with its measured lying, or with none where the book was not found in it. */
function laid(photo: CapturePhoto, from: CaptureLinesFrom): CapturePhoto {
  const next = { ...photo }, lie = foundLie(photo, from);
  if (lie === null) delete next.lies;
  else next.lies = lie;
  return next;
}

/** What a book does by itself as photographs arrive: line up a book nobody has started on, or fit newcomers to one that is. */
export function arrived(recipe: CaptureRecipe, known: ReadonlySet<string>): CaptureRecipe {
  if (recipe.pass === 'split') return recipe;
  const plain = (photo: CapturePhoto): boolean =>
    !isComplete(photo) && photo.pages.every((page) => !page.struck) && (photo.split !== null || photo.pages.every((page) => isWholeFrameTurned(page.quad)));
  if (standings(recipe.book).length === 0) return recipe.photos.every(plain) ? linedUp(recipe) ?? recipe : recipe;
  const fresh = new Set(recipe.photos.filter((photo) => !known.has(photo.id) && photo.lies === undefined && plain(photo)).map((photo) => photo.id));
  if (fresh.size === 0) return recipe;
  const photos = recipe.photos.map((photo) => {
    const lines = fresh.has(photo.id) ? linesFor(recipe.book, parityOf(recipe, photo.id)) : undefined;
    if (lines?.from === undefined) return photo;
    const here = laid(photo, lines.from);
    return wearing(here, lines) ?? here;
  });
  return { ...recipe, photos, order: orderFor(photos, recipe.order) };
}

/** What lining up did, and which photographs it left for a person. */
export function linedSays(recipe: CaptureRecipe): string {
  const missed = recipe.photos.filter((photo) => photo.lies === undefined).length;
  if (missed === 0) return 'Every photograph is lined up under the global guides.';
  return `The photographs are lined up under the global guides, except ${missed === 1 ? 'one where' : `${missed} where`} the book was not found. Look for the ? in the editor.`;
}

export function lineUp(this: CaptureService): void {
  const recipe = this.current();
  if (recipe === null) return;
  const next = linedUp(recipe);
  if (next === null) {
    this.notices.notice.set('The book could not be made out in enough of these photographs, so nothing was moved.');
    return;
  }
  this.change(() => next);
  this.notices.notice.set(linedSays(next));
}

/**
 * MOVE OR SIZE ONE PHOTOGRAPH under the guides. The page's own points are carried the opposite way on the photograph,
 * which is the same thing, so it goes on following the book if it did, and stays finalized if it was.
 */
export function placePhoto(this: CaptureService, photoId: string, lie: CaptureLie): void {
  this.change((recipe) => ({
    ...recipe,
    photos: recipe.photos.map((photo) => {
      if (photo.id !== photoId) return photo;
      const moved: CapturePhoto = { ...photo, lies: lie };
      const lines = linesFor(recipe.book, parityOf(recipe, photoId));
      if (!isComplete(photo) && lines !== undefined && recipe.pass !== 'split') return wearing(moved, lines) ?? photo;
      const from = fromOf(photo) ?? lines?.from, to = fromOf(moved);
      if (from === undefined || to === null) return photo;
      const quads = photo.pages.map((page) => carryQuad(page.quad, from, to));
      // A page's own points are the person's work, so a move that would push one off the photograph is not made.
      if (quads.some((quad: CaptureQuad) => quad.some(([x, y]) => x < 0 || y < 0 || x > 1 || y > 1))) return photo;
      return {
        ...moved,
        split: photo.split === null ? null : carrySplit(photo.split, from, to),
        pages: photo.pages.map((page, seat) => ({ ...page, quad: quads[seat]! })),
      };
    }),
  }));
}

/** Put a photograph back where its book was found. */
export function placeAsFound(this: CaptureService, photoId: string): void {
  const recipe = this.current(), photo = recipe?.photos.find((one) => one.id === photoId);
  const from = recipe === null ? null : linesFrom(recipe, photoId);
  const lie = photo === undefined || from === null ? null : foundLie(photo, from);
  if (lie !== null) this.placePhoto(photoId, lie);
}
