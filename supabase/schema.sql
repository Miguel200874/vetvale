-- =============================================================================
-- VetVale — Esquema Supabase para Assistente de Consultas Veterinárias
-- Cole no SQL Editor do Supabase (ou use como migration).
-- Requer: extensão pgcrypto (geralmente já ativa no Supabase para gen_random_uuid)
-- =============================================================================

-- Extensões úteis
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- -----------------------------------------------------------------------------
-- Tipos enumerados
-- -----------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE public.user_role AS ENUM ('admin', 'veterinarian', 'assistant');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.consultation_status AS ENUM (
    'scheduled',
    'in_progress',
    'completed',
    'cancelled'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE public.animal_sex AS ENUM ('male', 'female', 'unknown');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- Clínicas (multi-tenant)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.clinics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  legal_name TEXT,
  tax_id TEXT,
  phone TEXT,
  email TEXT,
  address_line TEXT,
  city TEXT,
  state TEXT,
  postal_code TEXT,
  country TEXT DEFAULT 'BR',
  logo_url TEXT,
  settings JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- Perfis (ligados a auth.users)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  clinic_id UUID REFERENCES public.clinics (id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  professional_registry TEXT,
  role public.user_role NOT NULL DEFAULT 'veterinarian',
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- Tutores (donos)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.owners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES public.clinics (id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  document_id TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_owners_clinic ON public.owners (clinic_id);

-- -----------------------------------------------------------------------------
-- Animais
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.animals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES public.clinics (id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES public.owners (id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  species TEXT NOT NULL,
  breed TEXT,
  birth_date DATE,
  sex public.animal_sex DEFAULT 'unknown',
  weight_kg NUMERIC(8, 3),
  microchip TEXT,
  color_markings TEXT,
  allergies TEXT,
  chronic_conditions TEXT,
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_animals_clinic ON public.animals (clinic_id);
CREATE INDEX IF NOT EXISTS idx_animals_owner ON public.animals (owner_id);
CREATE INDEX IF NOT EXISTS idx_animals_name ON public.animals (clinic_id, name);

-- -----------------------------------------------------------------------------
-- Consultas
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.consultations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES public.clinics (id) ON DELETE CASCADE,
  animal_id UUID NOT NULL REFERENCES public.animals (id) ON DELETE RESTRICT,
  veterinarian_id UUID NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  status public.consultation_status NOT NULL DEFAULT 'in_progress',
  chief_complaint TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  voice_device_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_consultations_clinic ON public.consultations (clinic_id);
CREATE INDEX IF NOT EXISTS idx_consultations_animal ON public.consultations (animal_id);
CREATE INDEX IF NOT EXISTS idx_consultations_vet ON public.consultations (veterinarian_id);
CREATE INDEX IF NOT EXISTS idx_consultations_status ON public.consultations (clinic_id, status);

-- -----------------------------------------------------------------------------
-- Transcrições (fala → texto), pode haver vários segmentos por sessão
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.consultation_transcripts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id UUID NOT NULL REFERENCES public.consultations (id) ON DELETE CASCADE,
  sequence_no INT NOT NULL DEFAULT 0,
  raw_text TEXT NOT NULL,
  language TEXT DEFAULT 'pt-BR',
  confidence NUMERIC(5, 4),
  source TEXT DEFAULT 'microphone',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_transcripts_consultation ON public.consultation_transcripts (consultation_id, sequence_no);

-- -----------------------------------------------------------------------------
-- Dados estruturados extraídos pela IA (sintomas, exames, etc.)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.consultation_clinical_data (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id UUID NOT NULL UNIQUE REFERENCES public.consultations (id) ON DELETE CASCADE,
  symptoms JSONB DEFAULT '[]'::jsonb,
  physical_exam JSONB DEFAULT '{}'::jsonb,
  diagnostic_tests JSONB DEFAULT '[]'::jsonb,
  diagnosis TEXT,
  differential_diagnosis TEXT,
  treatment_plan TEXT,
  prognosis TEXT,
  follow_up_notes TEXT,
  ai_model_version TEXT,
  last_parsed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- Receitas
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.prescriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id UUID NOT NULL REFERENCES public.consultations (id) ON DELETE CASCADE,
  veterinarian_id UUID NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  general_instructions TEXT,
  valid_until DATE,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_prescriptions_consultation ON public.prescriptions (consultation_id);

CREATE TABLE IF NOT EXISTS public.prescription_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id UUID NOT NULL REFERENCES public.prescriptions (id) ON DELETE CASCADE,
  sort_order INT NOT NULL DEFAULT 0,
  medication_name TEXT NOT NULL,
  active_ingredient TEXT,
  dosage TEXT,
  route TEXT,
  frequency TEXT,
  duration TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_prescription_items_rx ON public.prescription_items (prescription_id, sort_order);

-- -----------------------------------------------------------------------------
-- Relatório / resumo final da consulta
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.clinical_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id UUID NOT NULL UNIQUE REFERENCES public.consultations (id) ON DELETE CASCADE,
  title TEXT,
  summary_text TEXT NOT NULL,
  structured_summary JSONB DEFAULT '{}'::jsonb,
  pdf_storage_path TEXT,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- Comandos de voz registrados (abrir consulta, finalizar, etc.)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.voice_commands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id UUID REFERENCES public.consultations (id) ON DELETE SET NULL,
  clinic_id UUID NOT NULL REFERENCES public.clinics (id) ON DELETE CASCADE,
  user_id UUID REFERENCES public.profiles (id) ON DELETE SET NULL,
  command_type TEXT NOT NULL,
  raw_phrase TEXT,
  payload JSONB DEFAULT '{}'::jsonb,
  executed BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_voice_commands_clinic ON public.voice_commands (clinic_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- Histórico imutável (auditoria leve por consulta finalizada)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.consultation_history_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consultation_id UUID NOT NULL REFERENCES public.consultations (id) ON DELETE CASCADE,
  snapshot JSONB NOT NULL,
  snapshot_reason TEXT DEFAULT 'consultation_completed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_history_consultation ON public.consultation_history_snapshots (consultation_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- Trigger: updated_at
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'clinics',
    'profiles',
    'owners',
    'animals',
    'consultations',
    'consultation_clinical_data',
    'prescriptions',
    'clinical_reports'
  ]
  LOOP
    EXECUTE format('
      DROP TRIGGER IF EXISTS trg_%I_updated ON public.%I;
      CREATE TRIGGER trg_%I_updated
      BEFORE UPDATE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
    ', t, t, t, t);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- Função auxiliar: clinic do utilizador autenticado
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_user_clinic_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT clinic_id FROM public.profiles WHERE id = auth.uid()
$$;

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
ALTER TABLE public.clinics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.owners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.animals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consultations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consultation_transcripts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consultation_clinical_data ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prescriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prescription_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clinical_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consultation_history_snapshots ENABLE ROW LEVEL SECURITY;

-- Políticas: utilizadores autenticados só veem dados da própria clínica
-- (ajuste se precisar de admins globais)

CREATE POLICY "clinics_select_own"
  ON public.clinics FOR SELECT
  USING (id = public.current_user_clinic_id());

CREATE POLICY "clinics_update_own"
  ON public.clinics FOR UPDATE
  USING (id = public.current_user_clinic_id());

CREATE POLICY "profiles_select"
  ON public.profiles FOR SELECT
  USING (
    id = auth.uid()
    OR clinic_id = public.current_user_clinic_id()
  );

CREATE POLICY "profiles_insert_self"
  ON public.profiles FOR INSERT
  WITH CHECK (id = auth.uid());

CREATE POLICY "profiles_update_self"
  ON public.profiles FOR UPDATE
  USING (id = auth.uid());

CREATE POLICY "owners_all"
  ON public.owners FOR ALL
  USING (clinic_id = public.current_user_clinic_id())
  WITH CHECK (clinic_id = public.current_user_clinic_id());

CREATE POLICY "animals_all"
  ON public.animals FOR ALL
  USING (clinic_id = public.current_user_clinic_id())
  WITH CHECK (clinic_id = public.current_user_clinic_id());

CREATE POLICY "consultations_all"
  ON public.consultations FOR ALL
  USING (clinic_id = public.current_user_clinic_id())
  WITH CHECK (clinic_id = public.current_user_clinic_id());

CREATE POLICY "transcripts_all"
  ON public.consultation_transcripts FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = consultation_transcripts.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = consultation_transcripts.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  );

CREATE POLICY "clinical_data_all"
  ON public.consultation_clinical_data FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = consultation_clinical_data.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = consultation_clinical_data.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  );

CREATE POLICY "prescriptions_all"
  ON public.prescriptions FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = prescriptions.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = prescriptions.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  );

CREATE POLICY "prescription_items_all"
  ON public.prescription_items FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.prescriptions p
      JOIN public.consultations c ON c.id = p.consultation_id
      WHERE p.id = prescription_items.prescription_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.prescriptions p
      JOIN public.consultations c ON c.id = p.consultation_id
      WHERE p.id = prescription_items.prescription_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  );

CREATE POLICY "reports_all"
  ON public.clinical_reports FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = clinical_reports.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = clinical_reports.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  );

CREATE POLICY "voice_commands_all"
  ON public.voice_commands FOR ALL
  USING (clinic_id = public.current_user_clinic_id())
  WITH CHECK (clinic_id = public.current_user_clinic_id());

CREATE POLICY "history_snapshots_all"
  ON public.consultation_history_snapshots FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = consultation_history_snapshots.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.consultations c
      WHERE c.id = consultation_history_snapshots.consultation_id
        AND c.clinic_id = public.current_user_clinic_id()
    )
  );

-- -----------------------------------------------------------------------------
-- Novo utilizador: criar perfil após signup (opcional — descomente se usar trigger)
-- -----------------------------------------------------------------------------
-- CREATE OR REPLACE FUNCTION public.handle_new_user()
-- RETURNS TRIGGER
-- LANGUAGE plpgsql
-- SECURITY DEFINER
-- SET search_path = public
-- AS $$
-- BEGIN
--   INSERT INTO public.profiles (id, full_name, clinic_id)
--   VALUES (
--     NEW.id,
--     COALESCE(NEW.raw_user_meta_data->>'full_name', 'Utilizador'),
--     (NEW.raw_user_meta_data->>'clinic_id')::uuid
--   );
--   RETURN NEW;
-- END;
-- $$;
-- CREATE TRIGGER on_auth_user_created
--   AFTER INSERT ON auth.users
--   FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- -----------------------------------------------------------------------------
-- Realtime (opcional): ativar para transcripts em tempo real no dashboard
-- -----------------------------------------------------------------------------
-- No dashboard Supabase: Database > Replication > ativar para consultation_transcripts

COMMENT ON TABLE public.consultations IS 'Sessão de consulta; status completed após finalizar.';
COMMENT ON TABLE public.consultation_transcripts IS 'Segmentos STT da conversa.';
COMMENT ON TABLE public.consultation_clinical_data IS 'Campos estruturados extraídos por IA.';
COMMENT ON TABLE public.clinical_reports IS 'Resumo e relatório gerado ao finalizar.';

-- -----------------------------------------------------------------------------
-- App web VetVale — JSON por utilizador (sincronização + Realtime)
-- Aplicar o ficheiro: supabase/migrations/20260330120000_app_consultation_records.sql
-- Depois no dashboard: Database > Replication > ativar app_consultation_records
-- -----------------------------------------------------------------------------
