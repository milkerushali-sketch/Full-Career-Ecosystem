import React, { useEffect, useState } from 'react';
import {
  useGetMyCodingProfiles,
  getGetMyCodingProfilesQueryKey,
  useUpdateCodingProfiles,
  useRefreshCodingProfile,
  useDisconnectCodingProfile,
  useStartGitHubCodingProfileOAuth,
  getUserFriendlyErrorMessage,
} from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { Save, Loader2, RefreshCw, Link2, Unlink, ExternalLink } from 'lucide-react';
import { SiGithub, SiLeetcode, SiHackerrank, SiCodeforces } from 'react-icons/si';

type Platform = 'github' | 'leetcode' | 'hackerrank' | 'codeforces' | 'duolingo';

const platforms: Array<{
  id: Platform;
  name: string;
  icon: React.ComponentType<{ className?: string }> | null;
  usernameKey: 'githubUsername' | 'leetcodeUsername' | 'hackerrankUsername' | 'codeforcesUsername' | 'duolingoUsername';
  urlKey: 'githubUrl' | 'leetcodeUrl' | 'hackerrankUrl' | 'codeforcesUrl' | 'duolingoUrl';
  color: string;
}> = [
  { id: 'github', name: 'GitHub', icon: SiGithub, usernameKey: 'githubUsername', urlKey: 'githubUrl', color: 'text-foreground bg-muted' },
  { id: 'leetcode', name: 'LeetCode', icon: SiLeetcode, usernameKey: 'leetcodeUsername', urlKey: 'leetcodeUrl', color: 'text-[#FFA116] bg-[#FFA116]/10' },
  { id: 'hackerrank', name: 'HackerRank', icon: SiHackerrank, usernameKey: 'hackerrankUsername', urlKey: 'hackerrankUrl', color: 'text-[#00EA64] bg-[#00EA64]/10' },
  { id: 'codeforces', name: 'Codeforces', icon: SiCodeforces, usernameKey: 'codeforcesUsername', urlKey: 'codeforcesUrl', color: 'text-[#1F8ACB] bg-[#1F8ACB]/10' },
  { id: 'duolingo', name: 'Duolingo', icon: null, usernameKey: 'duolingoUsername', urlKey: 'duolingoUrl', color: 'text-[#58CC02] bg-[#58CC02]/10' },
];

export default function StudentCodingProfilesPage() {
  const { data: profiles, isLoading, isError, error, refetch } = useGetMyCodingProfiles({
    query: { queryKey: getGetMyCodingProfilesQueryKey(), meta: { suppressErrorToast: true } },
  });
  const updateProfiles = useUpdateCodingProfiles();
  const refreshProfile = useRefreshCodingProfile();
  const disconnectProfile = useDisconnectCodingProfile();
  const githubOAuth = useStartGitHubCodingProfileOAuth();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [formData, setFormData] = useState({
    githubUsername: '', githubUrl: '',
    leetcodeUsername: '', leetcodeUrl: '',
    hackerrankUsername: '', hackerrankUrl: '',
    codeforcesUsername: '', codeforcesUrl: '',
    duolingoUsername: '', duolingoUrl: '',
  });

  useEffect(() => {
    if (profiles) {
      setFormData({
        githubUsername: profiles.githubUsername || '',
        githubUrl: profiles.githubUrl || '',
        leetcodeUsername: profiles.leetcodeUsername || '',
        leetcodeUrl: profiles.leetcodeUrl || '',
        hackerrankUsername: profiles.hackerrankUsername || '',
        hackerrankUrl: profiles.hackerrankUrl || '',
        codeforcesUsername: profiles.codeforcesUsername || '',
        codeforcesUrl: profiles.codeforcesUrl || '',
        duolingoUsername: profiles.duolingoUsername || '',
        duolingoUrl: profiles.duolingoUrl || '',
      });
    }
  }, [profiles]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('github') === 'verified') {
      toast({ title: 'GitHub Verified', description: 'Your GitHub account identity was confirmed.' });
      queryClient.invalidateQueries({ queryKey: getGetMyCodingProfilesQueryKey() });
      window.history.replaceState({}, '', window.location.pathname);
    } else if (params.has('github')) {
      const message = params.get('reason') === 'username-mismatch'
        ? 'This GitHub account does not match the connected identity.'
        : params.get('reason') === 'invalid-profile-url'
          ? 'The linked GitHub profile URL does not match the saved username.'
          : 'GitHub verification could not be completed.';
      toast({ title: 'GitHub Verification Failed', description: message, variant: 'destructive' });
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [queryClient, toast]);

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setFormData((previous) => ({ ...previous, [event.target.name]: event.target.value }));
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    updateProfiles.mutate({ data: formData }, {
      onSuccess: (data) => {
        toast({ title: 'Success', description: 'Profile links updated. Numeric statistics are synchronized only from supported sources.' });
        queryClient.setQueryData(getGetMyCodingProfilesQueryKey(), data);
      },
      onError: (error) => toast({ title: 'Could not update profiles', description: getUserFriendlyErrorMessage(error, 'Your profile links were not updated.'), variant: 'destructive' }),
    });
  };

  const handleRefresh = (platform: Platform) => {
    refreshProfile.mutate({ platform }, {
      onSuccess: (data) => {
        const failed = data.sync.lastSyncStatus === 'FAILED' || data.sync.lastSyncStatus === 'UNAVAILABLE';
        toast({
          title: failed ? 'Verification or synchronization unavailable' : 'Profile checked',
          description: data.sync.error || `${platform} profile status: ${data.sync.verificationStatus}`,
          ...(failed ? { variant: 'destructive' as const } : {}),
        });
        queryClient.invalidateQueries({ queryKey: getGetMyCodingProfilesQueryKey() });
      },
      onError: (error) => toast({ title: 'Synchronization failed', description: getUserFriendlyErrorMessage(error, 'The platform could not be refreshed.'), variant: 'destructive' }),
    });
  };

  const handleDisconnect = (platform: Platform) => {
    disconnectProfile.mutate({ platform }, {
      onSuccess: (data) => {
        toast({
          title: 'Disconnected',
          description: data.revocationStatus === 'FAILED'
            ? `${platform} disconnected locally, but provider authorization could not be revoked.`
            : `${platform} link removed${data.revocationStatus === 'REVOKED' ? ' and authorization revoked' : ''}.`,
          ...(data.revocationStatus === 'FAILED' ? { variant: 'destructive' as const } : {}),
        });
        queryClient.invalidateQueries({ queryKey: getGetMyCodingProfilesQueryKey() });
      },
      onError: (error) => toast({ title: 'Disconnect failed', description: getUserFriendlyErrorMessage(error, 'The profile could not be disconnected.'), variant: 'destructive' }),
    });
  };

  const handleVerify = (platform: Platform) => {
    if (platform !== 'github') {
      handleRefresh(platform);
      return;
    }
    githubOAuth.mutate(undefined, {
      onSuccess: (data) => {
        if (data.url) window.location.assign(data.url);
      },
      onError: (error) => toast({ title: 'GitHub verification unavailable', description: getUserFriendlyErrorMessage(error, 'GitHub sign-in is currently unavailable.'), variant: 'destructive' }),
    });
  };

  if (isLoading) return <div className="space-y-6"><Skeleton className="h-64 w-full" /></div>;
  if (isError) {
    return (
      <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-5 text-sm">
        <p className="font-medium text-destructive">Unable to load coding profiles.</p>
        <p className="mt-1 text-muted-foreground">{getUserFriendlyErrorMessage(error, 'The profile service could not be reached.')}</p>
        <Button className="mt-3" size="sm" variant="outline" onClick={() => refetch()}>Retry</Button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">Coding & Language Profiles</h2>
        <p className="text-muted-foreground">Link profiles and synchronize only from supported sources.</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {platforms.map((platform) => {
          const username = profiles?.[platform.usernameKey];
          const sync = profiles?.syncData?.[platform.id];
          const stats = sync?.stats || {};
          const url = profiles?.[platform.urlKey];
          const Icon = platform.icon;
          return (
            <Card key={platform.id} className="overflow-hidden border-border/50">
              <CardContent className="p-5">
                <div className="flex items-center justify-between">
                  <div className={`p-3 rounded-full ${platform.color}`}>
                    {Icon ? <Icon className="h-7 w-7" /> : <span className="block h-7 w-7 text-center font-black">D</span>}
                  </div>
                  {sync?.verificationStatus && (
                    <Badge variant={sync.verificationStatus === 'VERIFIED' ? 'default' : sync.verificationStatus === 'VERIFICATION_FAILED' || sync.verificationStatus === 'PROFILE_NOT_FOUND' ? 'destructive' : 'secondary'}>
                      {sync.verificationStatus.replaceAll('_', ' ')}
                    </Badge>
                  )}
                </div>
                <h3 className="font-semibold text-lg mt-3">{platform.name}</h3>
                {username ? (
                  <div className="space-y-3 mt-2">
                    <p className="text-sm text-muted-foreground font-mono">{username}</p>
                    {url && <a href={url} target="_blank" rel="noreferrer" className="text-xs text-primary inline-flex items-center gap-1">Open profile <ExternalLink className="h-3 w-3" /></a>}
                    <div className="flex flex-wrap gap-2 text-xs">
                      <Badge variant={sync?.accountExists === true ? 'secondary' : sync?.accountExists === false ? 'destructive' : 'outline'}>
                        {sync?.accountExists === true ? 'Profile Found' : sync?.accountExists === false ? 'Profile Not Found' : 'Existence Not Checked'}
                      </Badge>
                      <Badge variant={sync?.ownershipVerified ? 'default' : 'outline'}>
                        {sync?.ownershipVerified ? 'Ownership Verified' : 'Ownership Unconfirmed'}
                      </Badge>
                    </div>
                    {Object.entries(stats).filter(([, value]) => value !== null).map(([key, value]) => (
                      <div key={key} className="flex justify-between rounded-md bg-muted/50 px-3 py-2 text-sm">
                        <span className="text-muted-foreground capitalize">{key.replace(/([A-Z])/g,' $1')}</span>
                        <span className="font-semibold">{String(value)}</span>
                      </div>
                    ))}
                    {sync && (
                      <div className="text-xs text-muted-foreground space-y-1">
                        <p>Source: {sync.dataSource}</p>
                        <p>Last success: {sync.lastSyncedAt ? new Date(sync.lastSyncedAt).toLocaleString() : 'Never'}</p>
                        <p>Last sync: {sync.lastSyncStatus}</p>
                        <p>Verification: {sync.verificationMethod}</p>
                        {sync.error && <p className="text-destructive">{sync.error}</p>}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => handleVerify(platform.id)} disabled={githubOAuth.isPending || refreshProfile.isPending}>
                        <Link2 className="mr-2 h-3 w-3" />
                        {platform.id === 'github'
                          ? sync?.ownershipVerified ? 'Reconnect' : 'Verify Account'
                          : platform.id === 'codeforces' || platform.id === 'leetcode' ? 'Check Public Profile' : 'Check Integration'}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => handleRefresh(platform.id)} disabled={refreshProfile.isPending}>
                        <RefreshCw className="mr-2 h-3 w-3" /> Refresh
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => handleDisconnect(platform.id)} disabled={disconnectProfile.isPending}>
                        <Unlink className="mr-2 h-3 w-3" /> Disconnect
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2 space-y-2">
                    <p className="text-sm text-muted-foreground italic">Not linked</p>
                    <Badge variant="outline">{sync?.verificationStatus ?? 'NOT_LINKED'}</Badge>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <form onSubmit={handleSubmit}>
          <CardHeader>
            <CardTitle>Update Profile Links</CardTitle>
            <CardDescription>Usernames and URLs only. Statistics are never accepted as manually verified achievements.</CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {platforms.map((platform) => (
              <div key={platform.id} className="grid grid-cols-1 gap-3 p-4 border rounded-lg">
                <h4 className="font-semibold">{platform.name}</h4>
                <div className="space-y-2">
                  <Label htmlFor={`${platform.id}-username`}>Username</Label>
                  <Input id={`${platform.id}-username`} name={platform.usernameKey} value={formData[platform.usernameKey]} onChange={handleChange} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`${platform.id}-url`}>Profile URL</Label>
                  <Input id={`${platform.id}-url`} name={platform.urlKey} value={formData[platform.urlKey]} onChange={handleChange} placeholder={`https://${platform.id}.com/...`} />
                </div>
              </div>
            ))}
          </CardContent>
          <div className="px-6 pb-6 pt-2">
            <Button type="submit" disabled={updateProfiles.isPending}>
              {updateProfiles.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Save Profile Links
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
