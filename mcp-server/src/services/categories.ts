export const FOCUS_EXPENSE_CATEGORIES = [
  "Alimentação",
  "Mercado",
  "Transporte",
  "Moradia",
  "Lazer",
  "Saúde",
  "Educação",
  "Serviços",
  "Assinatura",
  "Casa & Família",
  "Investimentos",
  "Outros",
] as const;

export const FOCUS_INCOME_CATEGORIES = [
  "Salário",
  "Investimento",
  "Investimentos",
  "Venda",
  "Freelance",
  "Outros",
] as const;

export const FOCUS_CALENDAR_CATEGORIES = ["Trabalho", "Pessoal", "Estudos"] as const;

export const FOCUS_PROJECT_CATEGORIES = ["Geral", "Pessoal", "Trabalho", "Estudos"] as const;

export function getCategoriesCatalog() {
  return {
    finances: {
      expense: [...FOCUS_EXPENSE_CATEGORIES],
      income: [...FOCUS_INCOME_CATEGORIES],
    },
    calendar: [...FOCUS_CALENDAR_CATEGORIES],
    projects: [...FOCUS_PROJECT_CATEGORIES],
    taskPriorities: ["low", "medium", "high"],
  };
}
