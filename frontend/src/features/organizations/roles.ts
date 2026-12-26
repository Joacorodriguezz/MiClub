/** Nombre del rol en castellano para la pantalla. Un rol desconocido no se muestra crudo. */
export function roleLabel(role: string): string {
  switch (role) {
    case 'OWNER':
      return 'Administrador';
    case 'ADMIN':
      return 'Tesorero';
    default:
      return 'Sin rol asignado';
  }
}
