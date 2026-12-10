import {
  getDefaultPermissions,
  hasModulePermission,
  hasPermission,
  roleHierarchy,
} from "@/lib/workspacePermissions";

describe("Workspace Role & Granular Module Permissions", () => {
  it("enforces strict role hierarchy ordering", () => {
    expect(roleHierarchy.owner).toBeGreaterThan(roleHierarchy.admin);
    expect(roleHierarchy.admin).toBeGreaterThan(roleHierarchy.member);
    expect(roleHierarchy.member).toBeGreaterThan(roleHierarchy.viewer);

    expect(hasPermission("owner", "admin")).toBe(true);
    expect(hasPermission("admin", "member")).toBe(true);
    expect(hasPermission("member", "viewer")).toBe(true);
    expect(hasPermission("viewer", "member")).toBe(false);
    expect(hasPermission("admin", "owner")).toBe(false);
  });

  it("grants owners and admins full operational defaults while restricting workspace settings to owner", () => {
    const ownerPerms = getDefaultPermissions("owner");
    const adminPerms = getDefaultPermissions("admin");

    expect(ownerPerms.tasks?.delete).toBe(true);
    expect(ownerPerms.settings?.manage).toBe(true);
    expect(adminPerms.tasks?.delete).toBe(true);
    expect(adminPerms.settings?.manage).toBe(false);
  });

  it("restricts viewer role to read-only defaults and blocks mutations", () => {
    const viewerMembership = { role: "viewer" };
    expect(hasModulePermission(viewerMembership, "tasks", "view")).toBe(true);
    expect(hasModulePermission(viewerMembership, "tasks", "create")).toBe(false);
    expect(hasModulePermission(viewerMembership, "tasks", "edit")).toBe(false);
    expect(hasModulePermission(viewerMembership, "tasks", "delete")).toBe(false);
    expect(hasModulePermission(viewerMembership, "files", "upload")).toBe(false);
  });

  it("respects custom per-member module permission overrides while keeping owner bypass", () => {
    const customMember = {
      role: "member",
      permissions: {
        tasks: { delete: true },
        finance: { view: true, manage: false },
      },
    };

    expect(hasModulePermission(customMember, "tasks", "delete")).toBe(true);
    expect(hasModulePermission(customMember, "tasks", "create")).toBe(true);
    expect(hasModulePermission(customMember, "finance", "view")).toBe(true);
    expect(hasModulePermission(customMember, "finance", "manage")).toBe(false);

    const ownerWithEmptyPerms = {
      role: "owner",
      permissions: { settings: { manage: false } },
    };
    expect(hasModulePermission(ownerWithEmptyPerms, "settings", "manage")).toBe(true);
  });
});
