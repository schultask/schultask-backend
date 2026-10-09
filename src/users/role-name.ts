export type RoleName = 'admin' | 'manager' | 'learner';

// The screens a person gets. A custom role counts as the role it is based on;
// what the person may do is decided by the role's permissions, not by this.
export function effectiveRole(roles: { name: string; baseRole: string | null }[]): RoleName {
  const names = roles.map((r) => r.baseRole ?? r.name);
  return names.includes('admin') ? 'admin' : names.includes('manager') ? 'manager' : 'learner';
}
