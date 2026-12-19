"""Shared toy setup for the per-paper notebooks: `from common import *`.

Convention (same as derivations/main.tex): t in [0,1], x0 ~ noise, x1 ~ data,
Gaussian path x_t = alpha_t * x1 + sigma_t * x0.

The oracle is a Gaussian mixture: its noised version is again a mixture, so log p_t and
the score are exact. Denoisers, velocities and flow maps are NOT given here: build them
from the score with your own derivations (Tweedie, notes §score/§fm) and test them against it.
"""
import math
import numpy as np
import torch
import torch.nn as nn
import matplotlib.pyplot as plt

torch.manual_seed(0)
np.random.seed(0)


# ---------- data ----------
class GMM:
    """Isotropic Gaussian mixture. means (K,d), stds (K,), weights (K,)."""

    def __init__(self, means, stds, weights=None):
        self.means = torch.as_tensor(means, dtype=torch.float32)
        K = len(self.means)
        self.stds = torch.as_tensor(stds, dtype=torch.float32).expand(K).clone()
        w = torch.ones(K) if weights is None else torch.as_tensor(weights, dtype=torch.float32)
        self.weights = w / w.sum()

    def sample(self, n, return_labels=False):
        k = torch.multinomial(self.weights, n, replacement=True)
        x = self.means[k] + self.stds[k, None] * torch.randn(n, self.means.shape[1])
        return (x, k) if return_labels else x

    def log_prob(self, x):
        d = x.shape[-1]
        diff = x[:, None, :] - self.means[None]
        var = self.stds ** 2
        lp = -0.5 * (diff ** 2).sum(-1) / var - 0.5 * d * torch.log(2 * math.pi * var)
        return torch.logsumexp(lp + torch.log(self.weights), dim=1)

    def score(self, x):
        x = x.detach().requires_grad_(True)
        return torch.autograd.grad(self.log_prob(x).sum(), x)[0]

    def noised(self, alpha, sigma):
        """Law of alpha*x1 + sigma*x0 with x1 ~ self, x0 ~ N(0, I)."""
        return GMM(alpha * self.means, torch.sqrt(alpha ** 2 * self.stds ** 2 + sigma ** 2), self.weights)


def eight_gaussians(radius=4.0, std=0.3):
    a = torch.arange(8) * 2 * math.pi / 8
    return GMM(radius * torch.stack([a.cos(), a.sin()], 1), std)


def two_moons(n, noise=0.08):
    t = torch.rand(n) * math.pi
    up = torch.rand(n) < 0.5
    x = torch.where(up[:, None], torch.stack([t.cos(), t.sin()], 1), torch.stack([1 - t.cos(), 0.5 - t.sin()], 1))
    return 2 * (x - torch.tensor([0.5, 0.25])) + noise * torch.randn(n, 2)


def checkerboard(n):
    x1 = torch.rand(n) * 4 - 2
    x2 = torch.rand(n) - torch.randint(0, 2, (n,)) * 2.0 + (x1.floor() % 2)
    return 2 * torch.stack([x1, x2], 1)


# ---------- model and training ----------
class MLP(nn.Module):
    """f(x, t1, t2, ...): any number of scalar times, each embedded with Fourier features."""

    def __init__(self, d=2, n_times=1, hidden=256, depth=3, out=None, n_freq=16):
        super().__init__()
        self.register_buffer("freq", torch.arange(1, n_freq + 1) * math.pi)
        layers, h = [], d + n_times * 2 * n_freq
        for _ in range(depth):
            layers += [nn.Linear(h, hidden), nn.SiLU()]
            h = hidden
        self.net = nn.Sequential(*layers, nn.Linear(h, out or d))

    def forward(self, x, *ts):
        emb = [torch.cat([(t.reshape(-1, 1) * self.freq).sin(), (t.reshape(-1, 1) * self.freq).cos()], 1).expand(len(x), -1) for t in ts]
        return self.net(torch.cat([x, *emb], 1))


def train(model, loss_fn, steps=5000, lr=1e-3, log_every=1000):
    """loss_fn(model) -> scalar tensor; it samples its own batch."""
    opt = torch.optim.Adam(model.parameters(), lr=lr)
    losses = []
    for i in range(steps):
        loss = loss_fn(model)
        opt.zero_grad()
        loss.backward()
        opt.step()
        losses.append(loss.item())
        if log_every and (i + 1) % log_every == 0:
            print(f"step {i + 1}: loss {np.mean(losses[-log_every:]):.4f}")
    return losses


# ---------- solvers (f(x, t) -> dx/dt) ----------
@torch.no_grad()
def euler(f, x, ts, return_path=False):
    path = [x]
    for t0, t1 in zip(ts[:-1], ts[1:]):
        x = x + (t1 - t0) * f(x, t0)
        path.append(x)
    return torch.stack(path) if return_path else x


@torch.no_grad()
def heun(f, x, ts):
    for t0, t1 in zip(ts[:-1], ts[1:]):
        h = t1 - t0
        k1 = f(x, t0)
        k2 = f(x + h * k1, t1)
        x = x + h * (k1 + k2) / 2
    return x


@torch.no_grad()
def euler_maruyama(f, g, x, ts):
    """dx = f(x,t) dt + g(t) dW. Works for decreasing ts too (dt < 0, noise uses |dt|)."""
    for t0, t1 in zip(ts[:-1], ts[1:]):
        h = t1 - t0
        x = x + h * f(x, t0) + g(t0) * abs(h) ** 0.5 * torch.randn_like(x)
    return x


# ---------- checks ----------
def mmd(x, y, bw=1.0):
    """RBF-kernel MMD^2 between two sample sets (biased estimate)."""
    k = lambda a, b: torch.exp(-torch.cdist(a, b) ** 2 / (2 * bw ** 2)).mean()
    return (k(x, x) + k(y, y) - 2 * k(x, y)).item()


def check(name, got, want, tol=1e-3):
    err = (torch.as_tensor(got) - torch.as_tensor(want)).abs().max().item()
    print(f"{'OK ' if err < tol else 'FAIL'} {name}: max abs error {err:.2e} (tol {tol})")
    return err < tol


def show(*xs, labels=None, lim=6, s=2):
    fig, axs = plt.subplots(1, len(xs), figsize=(4 * len(xs), 4), squeeze=False)
    for i, (ax, x) in enumerate(zip(axs[0], xs)):
        x = torch.as_tensor(x).detach()
        ax.scatter(x[:, 0], x[:, 1], s=s, alpha=0.5)
        ax.set_xlim(-lim, lim); ax.set_ylim(-lim, lim); ax.set_aspect("equal")
        if labels:
            ax.set_title(labels[i])
    plt.show()


if __name__ == "__main__":  # self-check: oracle score vs finite differences of log_prob
    g = eight_gaussians().noised(0.7, 0.5)
    x = torch.randn(5, 2)
    e = 1e-3 * torch.eye(2)
    fd = torch.stack([(g.log_prob(x + e[i]) - g.log_prob(x - e[i])) / 2e-3 for i in range(2)], 1)
    assert check("score vs finite differences", g.score(x), fd, tol=1e-2)
    assert two_moons(10).shape == checkerboard(10).shape == (10, 2)
    assert MLP(n_times=2)(torch.randn(4, 2), torch.rand(4), torch.rand(4)).shape == (4, 2)
