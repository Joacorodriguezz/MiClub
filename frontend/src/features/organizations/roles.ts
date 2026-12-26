/** Nombre del rol en castellano para la pantalla. Un rol desconocido no se muestra crudo. */
export function roleLabel(role: string): string {
  switch (role) {
    case 'OWNER':
      return 'Administrador del club';
    case 'ADMIN':
      return 'Rol administrativo';
    default:
      return 'Sin rol asignado';
  }
}
