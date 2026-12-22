import type { JournalDetail, JournalSummary } from "@tuke/api-contract";
import type { JournalsDeskContract } from "@tuke/features";

type JournalSaveState = JournalsDeskContract["saveState"];

export function sortJournalsMostRecentFirst(
  journals: ReadonlyArray<JournalSummary>,
): JournalSummary[] {
  return [...journals].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function summarizeJournalHtml(html: string): string {
  const plain = html
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return plain.length > 96 ? `${plain.slice(0, 93).trimEnd()}...` : plain;
}

export function detailToJournalSummary(detail: JournalDetail): JournalSummary {
  return {
    id: detail.id,
    title: detail.title,
    subtitle: detail.subtitle,
    preview: summarizeJournalHtml(detail.contentHtml),
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
  };
}

export function upsertAndSortJournals(
  journals: ReadonlyArray<JournalSummary>,
  entry: JournalSummary,
): JournalSummary[] {
  const present = journals.some((item) => item.id === entry.id);
  const combined = present
    ? journals.map((item) => (item.id === entry.id ? entry : item))
    : [entry, ...journals];
  return sortJournalsMostRecentFirst(combined);
}

export interface JournalsDeskState {
  readonly journals: ReadonlyArray<JournalSummary>;
  readonly activeJournal: JournalDetail | null;
  readonly isLoading: boolean;
  readonly isCreating: boolean;
  readonly isDeleting: boolean;
  readonly saveState: JournalSaveState;
  readonly errorMessage: string | null;
}

export const INITIAL_JOURNALS_DESK_STATE: JournalsDeskState = {
  journals: [],
  activeJournal: null,
  isLoading: true,
  isCreating: false,
  isDeleting: false,
  saveState: "saved",
  errorMessage: null,
};

export type JournalsDeskAction =
  | {
      readonly type: "journalsBootstrapped";
      readonly journals: ReadonlyArray<JournalSummary>;
      readonly activeDetail: JournalDetail | null;
    }
  | { readonly type: "journalsLoadFailed"; readonly message: string }
  | { readonly type: "journalLoaded"; readonly detail: JournalDetail }
  | { readonly type: "createJournalStarted" }
  | { readonly type: "createJournalSucceeded"; readonly detail: JournalDetail }
  | { readonly type: "createJournalFailed"; readonly message: string }
  | { readonly type: "deleteJournalStarted" }
  | {
      readonly type: "deleteJournalSucceeded";
      readonly deletedId: string;
      readonly nextDetail: JournalDetail | null;
    }
  | { readonly type: "deleteJournalFailed"; readonly message: string }
  | {
      readonly type: "journalTitleEdited";
      readonly journalId: string;
      readonly title: string;
    }
  | {
      readonly type: "journalSubtitleEdited";
      readonly journalId: string;
      readonly subtitle: string;
    }
  | {
      readonly type: "journalContentEdited";
      readonly journalId: string;
      readonly contentHtml: string;
    }
  | {
      readonly type: "journalSaveStateChanged";
      readonly state: JournalSaveState;
    }
  | {
      readonly type: "journalSaveSucceeded";
      readonly journalId: string;
      readonly updatedAt: string;
    }
  | { readonly type: "errorRaised"; readonly message: string };

export function journalsDeskReducer(
  state: JournalsDeskState,
  action: JournalsDeskAction,
): JournalsDeskState {
  switch (action.type) {
    case "journalsBootstrapped":
      return {
        ...state,
        journals: sortJournalsMostRecentFirst(action.journals),
        activeJournal: action.activeDetail,
        isLoading: false,
        saveState: "saved",
        errorMessage: null,
      };
    case "journalsLoadFailed":
      return {
        ...state,
        isLoading: false,
        errorMessage: action.message,
      };
    case "journalLoaded":
      return {
        ...state,
        activeJournal: action.detail,
        journals: upsertAndSortJournals(
          state.journals,
          detailToJournalSummary(action.detail),
        ),
        saveState: "saved",
        errorMessage: null,
      };
    case "createJournalStarted":
      return {
        ...state,
        isCreating: true,
        errorMessage: null,
      };
    case "createJournalSucceeded":
      return {
        ...state,
        isCreating: false,
        activeJournal: action.detail,
        journals: upsertAndSortJournals(
          state.journals,
          detailToJournalSummary(action.detail),
        ),
        saveState: "saved",
        errorMessage: null,
      };
    case "createJournalFailed":
      return {
        ...state,
        isCreating: false,
        errorMessage: action.message,
      };
    case "deleteJournalStarted":
      return {
        ...state,
        isDeleting: true,
        errorMessage: null,
      };
    case "deleteJournalSucceeded":
      return {
        ...state,
        isDeleting: false,
        journals: state.journals.filter(
          (entry) => entry.id !== action.deletedId,
        ),
        activeJournal: action.nextDetail,
        saveState: "saved",
        errorMessage: null,
      };
    case "deleteJournalFailed":
      return {
        ...state,
        isDeleting: false,
        errorMessage: action.message,
      };
    case "journalTitleEdited": {
      const normalizedTitle = action.title.trim() || "Untitled journal";
      return {
        ...state,
        saveState: "unsaved",
        activeJournal:
          state.activeJournal?.id === action.journalId
            ? { ...state.activeJournal, title: action.title }
            : state.activeJournal,
        journals: state.journals.map((entry) =>
          entry.id === action.journalId
            ? { ...entry, title: normalizedTitle }
            : entry,
        ),
      };
    }
    case "journalSubtitleEdited": {
      const normalizedSubtitle = action.subtitle.trim() || null;
      return {
        ...state,
        saveState: "unsaved",
        activeJournal:
          state.activeJournal?.id === action.journalId
            ? { ...state.activeJournal, subtitle: action.subtitle }
            : state.activeJournal,
        journals: state.journals.map((entry) =>
          entry.id === action.journalId
            ? { ...entry, subtitle: normalizedSubtitle }
            : entry,
        ),
      };
    }
    case "journalContentEdited": {
      const preview = summarizeJournalHtml(action.contentHtml);
      return {
        ...state,
        saveState: "unsaved",
        activeJournal:
          state.activeJournal?.id === action.journalId
            ? { ...state.activeJournal, contentHtml: action.contentHtml }
            : state.activeJournal,
        journals: state.journals.map((entry) =>
          entry.id === action.journalId ? { ...entry, preview } : entry,
        ),
      };
    }
    case "journalSaveStateChanged":
      return { ...state, saveState: action.state };
    case "journalSaveSucceeded":
      return {
        ...state,
        saveState: "saved",
        activeJournal:
          state.activeJournal?.id === action.journalId
            ? { ...state.activeJournal, updatedAt: action.updatedAt }
            : state.activeJournal,
        journals: sortJournalsMostRecentFirst(
          state.journals.map((entry) =>
            entry.id === action.journalId
              ? { ...entry, updatedAt: action.updatedAt }
              : entry,
          ),
        ),
      };
    case "errorRaised":
      return { ...state, errorMessage: action.message };
  }
}
