import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import i18n from '../i18n';
import { ExerciseService, FormationService, LibraryService } from '../services';
import BasicsLibrary from './BasicsLibrary';
import ExercisesLibrary from './ExercisesLibrary';
import PrinciplesLibrary from './PrinciplesLibrary';
import TacticsLibrary from './TacticsLibrary';

vi.mock('../lib/useLibraryScope', () => ({
  useLibraryScope: () => ({ readOnly: false, showPersonal: false }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await i18n.changeLanguage('de');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(LibraryService, 'getBasics').mockResolvedValue([]);
  vi.spyOn(LibraryService, 'getPrinciples').mockResolvedValue([]);
  vi.spyOn(LibraryService, 'getTactics').mockResolvedValue([]);
  vi.spyOn(ExerciseService, 'getAll').mockResolvedValue([]);
  vi.spyOn(FormationService, 'getAll').mockResolvedValue([]);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it.each([
  [BasicsLibrary, 'addBasic', ['Name', 'Beschreibung'], 'nameRequired'],
  [PrinciplesLibrary, 'addPrinciple', ['Name', 'Beschreibung'], 'nameRequired'],
  [ExercisesLibrary, 'addExercise', ['Name', 'Beschreibung'], 'nameRequired'],
  [TacticsLibrary, 'addTactic', ['Name'], 'tacticNameRequired'],
] as const)('marks only the required inputs in %s', async (Library, openKey, labels, messageKey) => {
  const error = vi.spyOn(toast, 'error').mockReturnValue('required-field-error');
  await act(async () => root.render(<Library personalOnly />));

  const button = (text: string) =>
    Array.from(container.querySelectorAll('button')).find(element => element.textContent?.trim() === text)!;

  await act(async () => button(i18n.t(`libraries.${openKey}`)).click());

  const required = Array.from(container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:required, textarea:required'));
  expect(required.map(control => control.labels?.[0]?.textContent)).toEqual(labels.map(label => `${label}*`));
  expect(container.querySelectorAll('[title="Pflichtfeld"]')).toHaveLength(labels.length);

  await act(async () => button(i18n.t('common.save')).click());
  expect(error).toHaveBeenCalledWith(i18n.t(`libraries.${messageKey}`));
});
