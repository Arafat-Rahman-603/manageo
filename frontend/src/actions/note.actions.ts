"use server";

import { revalidatePath } from "next/cache";
import { BackendHttpError, backendFetch } from "@/lib/backend-client";

// --- Groups ---

export async function getNoteGroups() {
  try {
    const res = await backendFetch<{ success: boolean; groups?: any[] }>("/api/note-groups"); // eslint-disable-line @typescript-eslint/no-explicit-any
    return { groups: res.groups || [] };
  } catch {
    return { groups: [] };
  }
}

export async function getNoteGroup(slug: string) {
  try {
    const res = await backendFetch<{ success: boolean; group?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/note-groups/${encodeURIComponent(slug)}`
    );
    return { group: res.group || null };
  } catch {
    return { group: null };
  }
}

export async function createNoteGroup(data: { name: string; description?: string; icon?: string }) {
  try {
    const res = await backendFetch<{ success: boolean; group?: any }>("/api/note-groups", { // eslint-disable-line @typescript-eslint/no-explicit-any
      method: "POST",
      body: data,
    });
    revalidatePath("/dashboard/notes");
    return { success: true, group: res.group };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function updateNoteGroup(
  groupId: string,
  data: { name?: string; description?: string; icon?: string }
) {
  try {
    const res = await backendFetch<{ success: boolean; group?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/note-groups/${encodeURIComponent(groupId)}`,
      {
        method: "PATCH",
        body: data,
      }
    );
    revalidatePath("/dashboard/notes");
    return { success: true, group: res.group };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function deleteNoteGroup(groupId: string) {
  try {
    await backendFetch(`/api/note-groups/${encodeURIComponent(groupId)}`, {
      method: "DELETE",
    });

    revalidatePath("/dashboard/notes");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// --- Notes ---

export async function getNotes(groupId: string) {
  try {
    const res = await backendFetch<{ success: boolean; notes?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/notes?groupId=${encodeURIComponent(groupId)}`
    );

    return { notes: res.notes || [] };
  } catch {
    return { notes: [] };
  }
}

export async function getNote(groupId: string, slug: string) {
  try {
    const res = await backendFetch<{ success: boolean; note?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/notes/${encodeURIComponent(slug)}?groupId=${encodeURIComponent(groupId)}`
    );
    return { note: res.note || null };
  } catch (err) {
    if (err instanceof BackendHttpError && err.status === 403) {
      return { note: null, error: "Access denied" };
    }
    return { note: null };
  }
}

export async function createNote(
  groupId: string,
  data: {
    title: string;
    date?: string;
    content?: string;
    visibility?: "workspace" | "private" | "restricted";
    visibleToMembers?: string[];
    editableBy?: "workspace" | "creator_only" | "restricted";
    editableByMembers?: string[];
    customFields?: Array<Record<string, unknown>>;
    attachments?: {
      url: string;
      publicId: string;
      resourceType?: string;
      originalFilename?: string;
    }[];
  }
) {
  try {
    const res = await backendFetch<{ success: boolean; note?: any }>("/api/notes", { // eslint-disable-line @typescript-eslint/no-explicit-any
      method: "POST",
      body: {
        ...data,
        groupId,
      },
    });

    revalidatePath("/dashboard/notes", "layout");
    return { success: true, note: res.note };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function updateNote(
  noteId: string,
  data: {
    title?: string;
    date?: string;
    content?: string;
    visibility?: "workspace" | "private" | "restricted";
    visibleToMembers?: string[];
    editableBy?: "workspace" | "creator_only" | "restricted";
    editableByMembers?: string[];
    customFields?: Array<Record<string, unknown>>;
    attachments?: {
      url: string;
      publicId: string;
      resourceType?: string;
      originalFilename?: string;
    }[];
  }
) {
  try {
    const res = await backendFetch<{ success: boolean; note?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/notes/${encodeURIComponent(noteId)}`,
      {
        method: "PATCH",
        body: data,
      }
    );

    revalidatePath("/dashboard/notes");
    revalidatePath("/dashboard/notes", "layout");
    return { success: true, note: res.note };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function deleteNote(noteId: string) {
  try {
    await backendFetch(`/api/notes/${encodeURIComponent(noteId)}`, {
      method: "DELETE",
    });

    revalidatePath("/dashboard/notes");
    revalidatePath("/dashboard/notes", "layout");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}
