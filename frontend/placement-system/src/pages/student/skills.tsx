import React, { useState } from 'react';
import {
  useListMySkills,
  getListMySkillsQueryKey,
  useRemoveSkill,
  useListMySkillSuggestions,
  getListMySkillSuggestionsQueryKey,
  useRefreshMySkillSuggestions,
  useAcceptSkillSuggestion,
  useRejectSkillSuggestion,
  type SkillSuggestion,
  type SkillSuggestionAccept,
} from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { toastRequestError } from '@/lib/errors';
import { X, Loader2, Target, Check, RefreshCw, Sparkles, ExternalLink } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { Badge } from '@/components/ui/badge';

type SuggestionChoice = {
  name: string;
  category: string;
  level: SkillSuggestionAccept['level'] | '';
};

export default function StudentSkillsPage() {
  const { data: skills, isLoading } = useListMySkills({
    query: { queryKey: getListMySkillsQueryKey() }
  });
  const { data: suggestions, isLoading: suggestionsLoading } = useListMySkillSuggestions({
    query: { queryKey: getListMySkillSuggestionsQueryKey() }
  });
  
  const removeSkill = useRemoveSkill();
  const refreshSuggestions = useRefreshMySkillSuggestions();
  const acceptSuggestion = useAcceptSkillSuggestion();
  const rejectSuggestion = useRejectSkillSuggestion();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [suggestionChoices, setSuggestionChoices] = useState<Record<number, SuggestionChoice>>({});
  const predefinedCategories = ["Technical", "Programming Languages", "Frameworks & Libraries", "Database", "Frontend", "Tools", "Soft Skills", "Domain Knowledge"];

  const choiceFor = (suggestion: SkillSuggestion): SuggestionChoice =>
    suggestionChoices[suggestion.id] ?? {
      name: suggestion.name,
      category: suggestion.category,
      level: '',
    };

  const updateSuggestionChoice = (suggestion: SkillSuggestion, update: Partial<SuggestionChoice>) => {
    setSuggestionChoices(current => ({
      ...current,
      [suggestion.id]: {
        ...(current[suggestion.id] ?? {
          name: suggestion.name,
          category: suggestion.category,
          level: '',
        }),
        ...update,
      },
    }));
  };

  const invalidateSkillsAndSuggestions = () => {
    queryClient.invalidateQueries({ queryKey: getListMySkillsQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListMySkillSuggestionsQueryKey() });
  };

  const handleRefreshSuggestions = () => {
    refreshSuggestions.mutate(undefined, {
      onSuccess: (updated) => {
        invalidateSkillsAndSuggestions();
        toast({
          title: 'Suggestions updated',
          description: updated.length
            ? `${updated.length} pending skill suggestion${updated.length === 1 ? '' : 's'} available for review.`
            : 'No new skill suggestions were found.',
        });
      },
      onError: (error) => toastRequestError(error, 'Could not refresh suggestions', 'Your existing skills were not changed.')
    });
  };

  const handleAcceptSuggestion = (suggestion: SkillSuggestion) => {
    const choice = choiceFor(suggestion);
    if (!choice.name.trim() || !choice.category || !choice.level) return;
    acceptSuggestion.mutate({
      id: suggestion.id,
      data: { name: choice.name.trim(), category: choice.category, level: choice.level },
    }, {
      onSuccess: () => {
        invalidateSkillsAndSuggestions();
        setSuggestionChoices(current => {
          const next = { ...current };
          delete next[suggestion.id];
          return next;
        });
        toast({ title: 'Skill confirmed', description: 'The skill was added using your selected proficiency.' });
      },
      onError: (error) => toastRequestError(error, 'Could not confirm skill', 'The suggestion is still available for review.')
    });
  };

  const handleRejectSuggestion = (suggestion: SkillSuggestion) => {
    rejectSuggestion.mutate({ id: suggestion.id }, {
      onSuccess: () => {
        invalidateSkillsAndSuggestions();
        toast({ title: 'Suggestion dismissed', description: 'Your existing skills were not changed.' });
      },
      onError: (error) => toastRequestError(error, 'Could not dismiss suggestion', 'The suggestion remains available.')
    });
  };

  const handleRemove = (id: number) => {
    removeSkill.mutate({ id }, {
      onSuccess: () => {
        toast({ title: 'Success', description: 'Skill removed' });
        queryClient.invalidateQueries({ queryKey: getListMySkillsQueryKey() });
      },
      onError: (error) => toastRequestError(error, 'Could not remove skill', 'The skill was not removed.')
    });
  };

  if (isLoading) return <div className="space-y-4"><Skeleton className="h-12 w-48" /><Skeleton className="h-64 w-full" /></div>;

  // Group skills by category
  const skillsByCategory = (skills || []).reduce((acc, skill) => {
    if (!acc[skill.category]) acc[skill.category] = [];
    acc[skill.category]!.push(skill);
    return acc;
  }, {} as Record<string, NonNullable<typeof skills>>);

  const levelColors = {
    beginner: "bg-blue-500/10 text-blue-600 border-blue-500/20 dark:text-blue-400",
    intermediate: "bg-amber-500/10 text-amber-600 border-amber-500/20 dark:text-amber-400",
    advanced: "bg-emerald-500/10 text-emerald-600 border-emerald-500/20 dark:text-emerald-400"
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Skills Portfolio</h2>
          <p className="text-muted-foreground">Review skills detected from your coding profiles and projects.</p>
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-primary" /> Suggested skills
            </CardTitle>
            <CardDescription className="mt-1">
              Suggestions come from repository language metadata and technologies you listed for projects. They do not prove proficiency.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            onClick={handleRefreshSuggestions}
            disabled={refreshSuggestions.isPending}
          >
            {refreshSuggestions.isPending
              ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              : <RefreshCw className="mr-2 h-4 w-4" />}
            Refresh
          </Button>
        </CardHeader>
        <CardContent>
          {suggestionsLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : !suggestions?.length ? (
            <p className="text-sm text-muted-foreground">
              No pending suggestions. Refresh to check your saved coding-profile and project information.
            </p>
          ) : (
            <div className="space-y-4">
              {suggestions.map((suggestion) => {
                const choice = choiceFor(suggestion);
                const canAccept = Boolean(choice.name.trim() && choice.category && choice.level);
                return (
                  <div key={suggestion.id} className="rounded-lg border p-4">
                    <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold">{suggestion.name}</h3>
                          <Badge variant="outline">Needs your review</Badge>
                        </div>
                        <p className="mt-1 text-sm text-muted-foreground">
                          Detected evidence only; no proficiency level has been inferred.
                        </p>
                        <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                          {suggestion.evidence.map((evidence, index) => (
                            <li key={`${evidence.source}-${evidence.sourceReference ?? index}`} className="flex flex-wrap items-center gap-1">
                              <span>{evidence.sourceLabel}</span>
                              {evidence.sourceReference && /^https:\/\//i.test(evidence.sourceReference) && (
                                <a
                                  href={evidence.sourceReference}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
                                >
                                  View source <ExternalLink className="h-3 w-3" />
                                </a>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleRejectSuggestion(suggestion)}
                          disabled={rejectSuggestion.isPending || acceptSuggestion.isPending}
                        >
                          <X className="mr-1 h-4 w-4" /> Dismiss
                        </Button>
                      </div>
                    </div>
                    <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <div className="space-y-1">
                        <Label htmlFor={`suggestion-name-${suggestion.id}`}>Skill name</Label>
                        <Input
                          id={`suggestion-name-${suggestion.id}`}
                          value={choice.name}
                          maxLength={80}
                          onChange={(event) => updateSuggestionChoice(suggestion, { name: event.target.value })}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`suggestion-category-${suggestion.id}`}>Category</Label>
                        <Select
                          value={choice.category}
                          onValueChange={(category) => updateSuggestionChoice(suggestion, { category })}
                        >
                          <SelectTrigger id={`suggestion-category-${suggestion.id}`}>
                            <SelectValue placeholder="Choose a category" />
                          </SelectTrigger>
                          <SelectContent>
                            {[...new Set([...predefinedCategories, suggestion.category])].map(category => (
                              <SelectItem key={category} value={category}>{category}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`suggestion-level-${suggestion.id}`}>Your proficiency</Label>
                        <Select
                          value={choice.level}
                          onValueChange={(level: SkillSuggestionAccept['level']) => updateSuggestionChoice(suggestion, { level })}
                        >
                          <SelectTrigger id={`suggestion-level-${suggestion.id}`}>
                            <SelectValue placeholder="Choose your level" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="beginner">Beginner</SelectItem>
                            <SelectItem value="intermediate">Intermediate</SelectItem>
                            <SelectItem value="advanced">Advanced</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-end">
                        <Button
                          className="w-full"
                          onClick={() => handleAcceptSuggestion(suggestion)}
                          disabled={!canAccept || acceptSuggestion.isPending || rejectSuggestion.isPending}
                        >
                          {acceptSuggestion.isPending
                            ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            : <Check className="mr-2 h-4 w-4" />}
                          Confirm skill
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {(!skills || skills.length === 0) ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center h-64 text-center">
            <Target className="h-12 w-12 text-muted-foreground/30 mb-4" />
            <h3 className="text-lg font-medium text-foreground">No confirmed skills yet</h3>
            <p className="text-muted-foreground max-w-sm mt-1">
              Connect a supported coding profile or add technologies to your projects. Detected skills will appear above for your review.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {Object.entries(skillsByCategory).map(([category, catSkills]) => (
            <Card key={category} className="overflow-hidden">
              <CardHeader className="bg-muted/30 pb-4 border-b border-border/50">
                <CardTitle className="text-lg flex justify-between items-center">
                  {category}
                  <span className="text-xs font-normal text-muted-foreground bg-background px-2 py-1 rounded-full border">
                    {catSkills.length} skills
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <ul className="divide-y divide-border/50">
                  <AnimatePresence>
                    {catSkills.map(skill => (
                      <motion.li 
                        key={skill.id}
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        className="flex items-center justify-between p-4 hover:bg-muted/10 transition-colors"
                      >
                        <div>
                          <span className="font-medium">{skill.name}</span>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5">
                            <span className="text-xs text-muted-foreground">
                              {skill.source === 'GITHUB_REPOSITORY_LANGUAGE'
                                ? 'Source: GitHub repository'
                                : skill.source === 'STUDENT_PROJECT_TECH_STACK'
                                  ? 'Source: Project technology'
                                  : 'Source: Student provided'}
                            </span>
                            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                              {skill.verificationStatus === 'INDEPENDENTLY_VERIFIED'
                                ? 'Independently verified'
                                : skill.verificationStatus === 'STUDENT_CONFIRMED'
                                  ? 'Student confirmed'
                                  : 'System detected'}
                            </Badge>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className={`text-xs px-2.5 py-0.5 rounded-full border font-medium uppercase tracking-wider ${levelColors[skill.level]}`}>
                            {skill.level}
                          </span>
                          <Button 
                            variant="ghost" 
                            size="icon" 
                            className="h-8 w-8 text-muted-foreground hover:text-destructive opacity-50 hover:opacity-100" 
                            onClick={() => handleRemove(skill.id)}
                            disabled={removeSkill.isPending}
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                      </motion.li>
                    ))}
                  </AnimatePresence>
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}