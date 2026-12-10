"use server";

import { revalidatePath } from "next/cache";
import { backendFetch } from "@/lib/backend-client";

// 1. Sections
export async function getCustomSections(includeArchived: boolean = false) {
  try {
    const res = await backendFetch<{ success: boolean; sections?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections${includeArchived ? "?includeArchived=true" : ""}`
    );
    return { sections: res.sections || [] };
  } catch {
    return { sections: [] };
  }
}

export async function createCustomSection(data: {
  name: string;
  slug: string;
  icon?: string;
  description?: string;
  layout?: string;
}) {
  try {
    const res = await backendFetch<{ success: boolean; section?: unknown }>("/api/custom-sections", {
      method: "POST",
      body: data,
    });

    revalidatePath("/dashboard");
    return { success: true, section: res.section };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

// 2. Fields
export async function getCustomFields(sectionId: string) {
  try {
    const res = await backendFetch<{ success: boolean; fields?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections/${encodeURIComponent(sectionId)}/fields`
    );
    return { fields: res.fields || [] };
  } catch {
    return { fields: [] };
  }
}

// 3. Records
export async function getCustomRecords(sectionId: string) {
  try {
    const res = await backendFetch<{ success: boolean; records?: any[] }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections/${encodeURIComponent(sectionId)}/records`
    );
    return { records: res.records || [] };
  } catch {
    return { records: [] };
  }
}

export async function getCustomRecordBySlug(sectionId: string, slug: string) {
  try {
    const res = await backendFetch<{ success: boolean; record?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections/${encodeURIComponent(sectionId)}/records/${encodeURIComponent(slug)}`
    );
    return { record: res.record || null };
  } catch {
    return { record: null };
  }
}

export async function createCustomRecord(
  sectionId: string,
  title: string,
  date: Date | undefined,
  data: Record<string, unknown>,
  reminderTime?: string | null
) {
  try {
    const res = await backendFetch<{ success: boolean; record?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections/${encodeURIComponent(sectionId)}/records`,
      {
        method: "POST",
        body: {
          title,
          date: date instanceof Date ? date.toISOString() : date,
          data,
          reminderTime,
        },
      }
    );

    revalidatePath("/dashboard/custom");
    return { success: true, record: res.record };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

async function resolveSectionIdForRecord(recordId: string): Promise<string | null> {
  const { sections } = await getCustomSections(true);
  const sectionList = sections as Array<{ _id?: string }>;

  const results = await Promise.all(
    sectionList.map(async (s) => {
      if (!s._id) return null;
      try {
        const res = await backendFetch<{ success: boolean; record?: unknown }>(
          `/api/custom-sections/${encodeURIComponent(s._id)}/records/${encodeURIComponent(recordId)}`
        );
        if (res.record) return s._id;
      } catch {
        // Ignore non-matching sections
      }
      return null;
    })
  );

  return results.find((id): id is string => Boolean(id)) || null;
}

export async function updateCustomRecord(
  recordId: string,
  title: string,
  date: Date | undefined,
  data: Record<string, unknown>,
  reminderTime?: string | null
) {
  try {
    const sectionId = await resolveSectionIdForRecord(recordId);
    if (!sectionId) {
      throw new Error("Record not found or unauthorized");
    }

    const res = await backendFetch<{ success: boolean; record?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections/${encodeURIComponent(sectionId)}/records/${encodeURIComponent(recordId)}`,
      {
        method: "PATCH",
        body: {
          title,
          date: date instanceof Date ? date.toISOString() : date ?? null,
          data,
          reminderTime,
        },
      }
    );

    revalidatePath("/dashboard/custom");
    return { success: true, record: res.record };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function deleteCustomRecord(recordId: string) {
  try {
    const sectionId = await resolveSectionIdForRecord(recordId);
    if (!sectionId) {
      throw new Error("Record not found or unauthorized");
    }

    await backendFetch(
      `/api/custom-sections/${encodeURIComponent(sectionId)}/records/${encodeURIComponent(recordId)}`,
      {
        method: "DELETE",
      }
    );

    revalidatePath("/dashboard/custom");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function updateCustomSection(
  sectionId: string,
  data: { name?: string; icon?: string; description?: string }
) {
  try {
    const res = await backendFetch<{ success: boolean; section?: any }>( // eslint-disable-line @typescript-eslint/no-explicit-any
      `/api/custom-sections/${encodeURIComponent(sectionId)}`,
      {
        method: "PATCH",
        body: data,
      }
    );

    revalidatePath("/dashboard");
    return { success: true, section: res.section };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function updateCustomSectionAndFields(
  sectionId: string,
  data: {
    name: string;
    description: string;
    fields: { _id?: string; name: string; type: string; required: boolean }[];
  }
) {
  try {
    const typeMap: Record<string, string> = {
      text: "text",
      textarea: "longText",
      number: "number",
      date: "date",
      url: "url",
      email: "email",
      select: "select",
      longText: "longText",
    };

    const mappedFields = data.fields.map((f, idx) => ({
      _id: f._id,
      name: f.name,
      type: typeMap[f.type] || f.type,
      isRequired: f.required,
      sortOrder: idx,
    }));

    await backendFetch(`/api/custom-sections/${encodeURIComponent(sectionId)}`, {
      method: "PATCH",
      body: {
        name: data.name,
        description: data.description,
        fields: mappedFields,
      },
    });

    revalidatePath("/dashboard");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function setCustomSectionActiveStatus(sectionId: string, isActive: boolean) {
  try {
    await backendFetch(`/api/custom-sections/${encodeURIComponent(sectionId)}`, {
      method: "PATCH",
      body: { isActive },
    });

    revalidatePath("/dashboard");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function deleteCustomSection(sectionId: string) {
  try {
    await backendFetch(`/api/custom-sections/${encodeURIComponent(sectionId)}`, {
      method: "DELETE",
    });

    revalidatePath("/dashboard");
    return { success: true };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}
