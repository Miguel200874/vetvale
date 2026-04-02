-- =============================================================================
-- Arranque manual (correr UMA vez no SQL Editor do Supabase, como postgres)
-- Depois de criar o primeiro utilizador em Authentication > Users.
-- Substitua os UUIDs pelos valores reais da sua base de dados.
-- =============================================================================

-- 1) Criar a clínica
INSERT INTO public.clinics (name, legal_name, phone, email, city, country)
VALUES (
  'Clínica Veterinária Exemplo',
  'Exemplo Lda.',
  '+351 000 000 000',
  'contacto@clinica.pt',
  'Lisboa',
  'PT'
)
RETURNING id;

-- 2) Copie o id devolvido e associe ao perfil do veterinário (substitua os UUIDs)
-- UPDATE public.profiles
-- SET clinic_id = 'COLE_AQUI_O_UUID_DA_CLINICA'
-- WHERE id = 'COLE_AQUI_O_UUID_DO_AUTH_USER';

-- 3) (Opcional) Se o perfil ainda não existir após o registo, insira manualmente:
-- INSERT INTO public.profiles (id, full_name, clinic_id, role)
-- VALUES (
--   'COLE_AQUI_O_UUID_DO_AUTH_USER',
--   'Dr. Nome Completo',
--   'COLE_AQUI_O_UUID_DA_CLINICA',
--   'veterinarian'
-- );
