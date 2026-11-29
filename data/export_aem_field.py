"""Export an AEM rigid-element field for the AEM Studio timeline.

The JSON uses metres, radians and newtons. The flat field repeats (ux, uy,
theta) at element index row*n+column, with row zero at the bottom.

The input's case is exported: the confined panel or the laterally loaded
wall, the two benchmark cases of the manual. With --free a panel input also
gets free tension, a supplementary example outside the manual: the same panel
without the top and bottom restraints, which makes the lateral contraction of
the diagonal-spring model visible.

Reactions are sums over a whole support edge, so only the edges that a case
actually restrains are written:

    panel  topY_N, bottomY_N  vertical reactions of the top and bottom rows
           leftX_N            horizontal reaction of the left column
    wall   baseX_N            horizontal reaction of the fixed bottom row
    free   leftX_N            horizontal reaction of the left column
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from run_aem2d import ROOT, read_config

MAX_MESH = 160
MAX_NUMPY_MESH = 20
MAX_SPRINGS = 30
MAX_RATIOS = 24
MODELS = {'standard': 'baseline', 'diagonal': 'routeb'}
LOADS = {'panel': 'poisson_patch', 'wall': 'wall_bending', 'free': 'axial_free'}


def get_solver(n):
    try:
        from solver import solve_system
    except ModuleNotFoundError as exc:
        if exc.name != 'scipy':
            raise
        if n > MAX_NUMPY_MESH:
            raise ValueError(
                f'{MAX_NUMPY_MESH}보다 큰 격자는 SciPy가 필요합니다. '
                'python -m pip install -r requirements.txt를 실행하세요.'
            ) from exc
        from src.linsolve import solve_system
    return solve_system


def solve_field(config, n, case, model, nu, solve_system):
    import numpy as np
    from routeb_aem import assemble
    from src.materials import WallGeometry

    geometry = WallGeometry(config['width_m'], config['height_m'], config['thickness_m'])
    mesh, rows, cols, stiffness, applied, fixed, ndof = assemble(
        geometry, n, n, config['e_pa'], nu, config['traction_pa'],
        ns=config['springs_per_face'], model=MODELS[model], load=LOADS[case],
    )
    if not np.isfinite(stiffness).all() or not np.isfinite(applied).all():
        raise ValueError('강성 또는 하중을 표현할 수 있는 수치 범위를 초과했습니다.')
    displacement, matvec, _ = solve_system(rows, cols, stiffness, applied, fixed, ndof)
    residual = matvec(displacement) - applied
    free_dofs = np.ones(ndof, dtype=bool)
    free_dofs[fixed] = False
    load_scale = np.max(np.abs(applied))
    if (not np.isfinite(displacement).all() or not np.isfinite(residual).all()
            or load_scale == 0 or np.max(np.abs(residual[free_dofs])) / load_scale > 1e-8):
        raise ValueError('평형 조건을 만족하는 변위 해를 얻지 못했습니다.')

    # Support reactions are Ku-f at constrained DOFs only. Mask the free DOFs
    # so numerical residuals cannot appear as unconstrained boundary reactions.
    support = np.where(free_dofs, 0.0, residual).reshape(n, n, 3)
    if case == 'panel':
        reactions = {
            'topY_N': float(support[-1, :, 1].sum()),
            'bottomY_N': float(support[0, :, 1].sum()),
            'leftX_N': float(support[:, 0, 0].sum()),
        }
    elif case == 'wall':
        reactions = {'baseX_N': float(support[0, :, 0].sum())}
    else:
        reactions = {'leftX_N': float(support[:, 0, 0].sum())}
    effective_nu = None
    if case == 'free':
        # Mean strains between the outer element centres, as the site measures them.
        ux, uy, _ = displacement.reshape(n, n, 3).transpose(2, 0, 1)
        strain_x = (ux[:, -1] - ux[:, 0]).mean() / ((n - 1) * mesh.dx)
        strain_y = (uy[-1, :] - uy[0, :]).mean() / ((n - 1) * mesh.dy)
        if not strain_x > 0:
            raise ValueError('축방향 변형률이 양수가 아니어서 유효 포아송비를 구할 수 없습니다.')
        effective_nu = float(-strain_y / strain_x)
    return [float(f'{value:.12g}') for value in displacement], reactions, effective_nu


def make_bundle(config, n, cases, progress=lambda message: None):
    """Return displacement fields, reactions and the free-tension measurement."""
    if not 2 <= n <= MAX_MESH:
        raise ValueError(f'재생 격자는 2~{MAX_MESH} 사이입니다. --mesh로 지정하세요.')
    if config['springs_per_face'] > MAX_SPRINGS:
        raise ValueError(f'재생 파일은 면당 스프링 {MAX_SPRINGS}쌍까지 지원합니다.')
    if len(config['poisson_ratios']) > MAX_RATIOS:
        raise ValueError(f'재생 파일에는 포아송비를 최대 {MAX_RATIOS}개까지 넣을 수 있습니다.')
    solver = get_solver(n)
    fields, reactions, measurements = {}, {}, []
    for case in cases:
        fields[case], reactions[case] = {}, {}
        for model in MODELS:
            fields[case][model], reactions[case][model] = {}, {}
            for nu in config['poisson_ratios']:
                progress(f'{case} · {model} · ν={nu} · {n}×{n}')
                result, support, effective_nu = solve_field(config, n, case, model, nu, solver)
                fields[case][model][str(nu)] = result
                reactions[case][model][str(nu)] = support
                if effective_nu is not None:
                    measurements.append(dict(n=n, nu=nu, model=model, effectiveNu=effective_nu))
    result = {
        'schemaVersion': 1,
        'n': n,
        'width_m': config['width_m'],
        'height_m': config['height_m'],
        'thickness_m': config['thickness_m'],
        'e_gpa': config['e_pa'] / 1e9,
        'traction_mpa': config['traction_pa'] / 1e6,
        'springs_per_face': config['springs_per_face'],
        'fields': fields,
        'reactions': reactions,
    }
    if measurements:
        result['poissonConvergence'] = {'meshes': [n], 'series': measurements}
    return result


def main():
    parser = argparse.ArgumentParser(description='AEM Studio 재생용 요소 변위·회전 JSON을 계산합니다.')
    parser.add_argument('input', type=Path, help='원본 해석 입력 TXT')
    parser.add_argument('output', type=Path, nargs='?', help='기본값: outputs/<입력 이름>_field.json')
    parser.add_argument('--mesh', type=int, help=f'한 변의 요소 수 (2~{MAX_MESH}), 기본값은 입력 순서의 첫 격자')
    parser.add_argument('--free', action='store_true', help='패널 입력에 보조 예제인 자유 인장 결과를 함께 내보내기')
    parser.add_argument('--overwrite', action='store_true', help='기존 재생 JSON 덮어쓰기 허용')
    args = parser.parse_args()
    try:
        source = args.input.resolve()
        target = (args.output or ROOT / 'outputs' / f'{source.stem}_field.json').resolve()
        if source == target or (target.exists() and source.samefile(target)):
            raise ValueError('입력과 재생 파일은 서로 달라야 합니다.')
        if target.suffix.lower() != '.json':
            raise ValueError('재생 파일 이름은 .json으로 끝나야 합니다.')
        if target.exists() and not args.overwrite:
            raise ValueError(f'파일이 이미 있습니다: {target}\n다른 이름 또는 --overwrite를 사용하세요.')
        config = read_config(source.read_text(encoding='utf-8-sig'))
        n = config['aem_meshes'][0] if args.mesh is None else args.mesh
        if args.free and config['case'] != 'panel':
            raise ValueError('--free는 case = panel 입력에서만 사용할 수 있습니다.')
        cases = [config['case'], 'free'] if args.free else [config['case']]
        result = make_bundle(config, n, cases, lambda message: print(message, flush=True))
        payload = json.dumps(result, separators=(',', ':'), allow_nan=False)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('w' if args.overwrite else 'x', encoding='utf-8', newline='\n') as handle:
            handle.write(payload + '\n')
        print(f'완료: {target}')
    except ModuleNotFoundError as exc:
        if exc.name not in {'numpy', 'scipy'}:
            raise
        print('오류: python -m pip install -r requirements.txt를 실행하세요.', file=sys.stderr)
        return 2
    except (OSError, ValueError, RuntimeError, ArithmeticError) as exc:
        print(f'오류: {exc}', file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
