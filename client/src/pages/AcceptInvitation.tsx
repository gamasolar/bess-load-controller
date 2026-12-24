import { useState } from "react";
import { useRoute, useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import Entrada from "@/pages/e/Entrada";
import { toast } from "sonner";

export default function AcceptInvitation() {
  const [, params] = useRoute<{ token: string }>("/convite/:token");
  const [, setLocation] = useLocation();
  const token = params?.token ?? "";

  const inspect = trpc.invitations.inspect.useQuery({ token }, { enabled: !!token, retry: false });
  const utils = trpc.useUtils();

  const [form, setForm] = useState({ name: "", email: "", password: "", confirm: "" });

  const consume = trpc.invitations.consume.useMutation({
    onSuccess: () => {
      toast.success("Conta criada! Redirecionando…");
      utils.auth.me.invalidate();
      setTimeout(() => setLocation("/"), 600);
    },
    onError: (e) => toast.error(e.message),
  });

  if (inspect.isLoading) {
    return <Entrada titulo="Convite"><p className="cx-note" role="status">Conferindo o convite…</p></Entrada>;
  }

  if (!inspect.data || !inspect.data.valid) {
    return (
      <Entrada titulo="Convite inválido" sub={inspect.data?.reason ?? "Este link não pode ser usado."}>
        <Button onClick={() => setLocation("/login")}>Ir para o login</Button>
      </Entrada>
    );
  }

  const role = inspect.data.role;
  const passwordsMatch = form.password === form.confirm && form.password.length >= 8;
  const canSubmit = form.name.trim().length > 0 && /\S+@\S+\.\S+/.test(form.email) && passwordsMatch;

  return (
    <Entrada
      titulo="Bem-vindo à Gama Solar"
      sub={<>Complete o seu cadastro. <Badge variant="outline" className="ml-1 align-middle">{role === "admin" ? "Administrador" : "Usuário"}</Badge></>}
    >
      <div className="space-y-3">
        <div>
          <Label htmlFor="name">Nome completo</Label>
          <Input id="name" value={form.name} autoComplete="name" onChange={(e) => setForm({ ...form, name: e.target.value })} className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="email">E-mail</Label>
          <Input id="email" type="email" value={form.email} autoComplete="email" onChange={(e) => setForm({ ...form, email: e.target.value.toLowerCase() })} className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="pwd">Senha (mínimo 8 caracteres)</Label>
          <Input id="pwd" type="password" value={form.password} autoComplete="new-password" onChange={(e) => setForm({ ...form, password: e.target.value })} className="mt-1.5" />
        </div>
        <div>
          <Label htmlFor="pwd2">Confirmar senha</Label>
          <Input id="pwd2" type="password" value={form.confirm} autoComplete="new-password" onChange={(e) => setForm({ ...form, confirm: e.target.value })} className="mt-1.5" />
          {form.confirm.length > 0 && !passwordsMatch && (
            <p className="text-xs text-destructive mt-1">As senhas não coincidem ou têm menos de 8 caracteres.</p>
          )}
        </div>
      </div>
      <Button
        className="w-full"
        disabled={!canSubmit || consume.isPending}
        onClick={() => consume.mutate({ token, name: form.name, email: form.email, password: form.password })}
      >
        {consume.isPending ? "Criando a conta…" : "Criar conta"}
      </Button>
    </Entrada>
  );
}
